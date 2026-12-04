import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function verifyPostPurchase({ owner, rpc, as, ids, hold, check }) {
  async function privileged(name, values, role = "service_role") {
    const parameters = values.map((_, index) => `$${index + 1}`).join(",");
    return (
      await as(
        null,
        `select public.${name}(${parameters}) result`,
        values,
        role,
      )
    )[0].result;
  }

  async function fixture(label, capacity = 3) {
    const event = (
      await owner.query(
        "insert into public.events(host_id,title,category,organizer_name,status) values($1,$2,'concert','Demo host','published') returning id",
        [ids.host, label],
      )
    ).rows[0].id;
    const sessions = (
      await owner.query(
        "insert into public.event_sessions(event_id,starts_at,ends_at) values($1,'2099-11-22T06:00Z','2099-11-22T08:00Z'),($1,'2099-11-23T06:00Z','2099-11-23T08:00Z') returning id",
        [event],
      )
    ).rows.map(({ id }) => id);
    const category = (
      await owner.query(
        "insert into public.event_ticket_categories(event_id,name,price_minor,capacity) values($1,'Floor',25000,$2) returning id",
        [event, capacity],
      )
    ).rows[0].id;
    const numbered = (
      await owner.query(
        "insert into public.event_ticket_categories(event_id,name,price_minor,capacity,inventory_kind) values($1,'Numbered',25000,1,'numbered') returning id",
        [event],
      )
    ).rows[0].id;
    const seat = (
      await owner.query(
        "insert into public.event_seats(event_id,category_id,row_label,seat_number,row_index,columns,label) values($1,$2,'A',1,0,1,'A1') returning id",
        [event, numbered],
      )
    ).rows[0].id;
    return { event, sessions, category, numbered, seat };
  }

  const care = (user, booking) => rpc(user, "booking_care", [booking.id]);
  const tickets = (user, booking) => rpc(user, "booking_tickets", [booking.id]);
  const start = (user, booking) =>
    rpc(user, "begin_demo_payment", [
      booking.id,
      randomUUID(),
      booking.quote_version,
      booking.refund_policy.id,
    ]);
  const receivePayment = (attempt, reference = randomUUID()) =>
    privileged("record_demo_callback", [
      reference,
      attempt.id,
      attempt.booking_id,
      attempt.amount_minor,
      "BDT",
      "succeeded",
    ]);
  const receiveRefund = (refund, outcome, reference = randomUUID()) =>
    privileged("record_refund_callback", [
      reference,
      refund.id,
      refund.amount_minor,
      "BDT",
      outcome,
    ]);
  const refundArgs = (booking, quote, selection, key = randomUUID()) => [
    booking.id,
    key,
    selection.map(({ id }) => id),
    quote.mode,
    selection.reduce((total, item) => total + item.refund_minor, 0),
    quote.schedule?.id ?? null,
  ];
  const gaHold = (user, f, quantity = 1, session = f.sessions[0]) =>
    hold(user, session, [], [{ category_id: f.category, quantity }]);
  const signIn = (user, f, session, code) =>
    rpc(user, "check_in_ticket", [f.event, session, code]);
  const availability = (session) =>
    rpc(null, "session_availability", [session]);
  const conflict = (error) => error.code === "PT409";
  const unavailable = (error) => error.code === "P0002";
  const forbidden = (error) => error.code === "42501";

  async function schedule(
    f,
    session,
    action,
    revised = null,
    key = randomUUID(),
  ) {
    const operations = await rpc(ids.host, "event_operations", [f.event]);
    const scoped = operations.sessions.filter(
      (item) => !item.canceled_at && (!session || item.id === session),
    );
    const expected = Object.fromEntries(
      scoped.map(({ id, starts_at, ends_at, revision }) => [
        id,
        { starts_at, ends_at, revision },
      ]),
    );
    return [
      f.event,
      key,
      session,
      action,
      "Faculty demo schedule update",
      revised,
      JSON.stringify(expected),
    ];
  }

  await check(
    "Sprint 3 paid allocation, accepted policy, cutoff, provider replay, and check-in contention",
    async () => {
      const f = await fixture("Discounted partial refund");
      const session = f.sessions[0];
      await rpc(ids.host, "save_promo", [
        f.event,
        null,
        null,
        JSON.stringify({
          code: "LESS50",
          kind: "fixed",
          value: 5000,
          starts_at: "2000-01-01T00:00:00Z",
          ends_at: "2099-12-01T00:00:00Z",
          minimum_subtotal_minor: 0,
          usage_limit: null,
          per_customer_limit: null,
          enabled: true,
        }),
      ]);
      const held = await gaHold(ids.a, f, 3);
      const quoted = await rpc(ids.a, "apply_checkout_promo", [
        held.id,
        "LESS50",
      ]);
      const payment = await start(ids.a, quoted);
      assert.equal(payment.amount_minor, 70000);
      await receivePayment(payment);

      await rpc(ids.host, "save_refund_policy", [
        f.event,
        quoted.refund_policy.id,
        168,
        25,
      ]);
      const options = await care(ids.a, held);
      assert.equal(options.terms.cutoff_hours, 24);
      assert.deepEqual(
        options.options.map((item) => item.refund_minor),
        [23333, 23333, 23334],
      );
      const exact = (
        await owner.query(
          `select private.refund_options(b,s.starts_at - interval '24 hours') as exact,
       private.refund_options(b,s.starts_at - interval '24 hours' + interval '1 microsecond') as late
       from public.bookings b join public.event_sessions s on b.session_id = s.id where b.id=$1`,
          [held.id],
        )
      ).rows[0];
      assert(exact.exact.options.every((item) => item.eligible));
      assert(
        exact.late.options.every(
          (item) => !item.eligible && item.reason.includes("cutoff"),
        ),
      );

      const args = refundArgs(held, options, options.options.slice(0, 1));
      const sameRequest = await Promise.all([
        rpc(ids.a, "request_refund", args),
        rpc(ids.a, "request_refund", args),
      ]);
      assert.equal(sameRequest[0].id, sameRequest[1].id);
      const submitted = sameRequest[0];
      await assert.rejects(rpc(ids.b, "booking_care", [held.id]), unavailable);
      await assert.rejects(
        rpc(ids.b, "playable_refund", [held.id, submitted.id]),
        unavailable,
      );
      await assert.rejects(
        privileged(
          "record_refund_callback",
          [
            randomUUID(),
            submitted.id,
            submitted.amount_minor,
            "BDT",
            "succeeded",
          ],
          "authenticated",
        ),
        forbidden,
      );
      const uncertainRef = randomUUID();
      assert.equal(
        (await receiveRefund(submitted, "uncertain", uncertainRef)).state,
        "uncertain",
      );
      assert.equal(
        (await receiveRefund(submitted, "uncertain", uncertainRef)).history
          .length,
        2,
      );
      assert.equal(
        (await availability(session)).categories.find(
          (item) => item.id === f.category,
        ).remaining,
        0,
      );
      const refundRef = randomUUID();
      assert.equal(
        (await receiveRefund(submitted, "succeeded", refundRef)).state,
        "succeeded",
      );
      assert.equal(
        (await receiveRefund(submitted, "succeeded", refundRef)).history.length,
        3,
      );
      assert.equal(
        (await availability(session)).categories.find(
          (item) => item.id === f.category,
        ).remaining,
        1,
      );

      const remaining = await care(ids.a, held);
      const second = remaining.options[1];
      const oldCredentials = await tickets(ids.a, held);
      const failure = await rpc(
        ids.a,
        "request_refund",
        refundArgs(held, remaining, [second]),
      );
      assert.equal((await tickets(ids.a, held))[1].status, "refund_pending");
      assert.equal((await receiveRefund(failure, "failed")).state, "failed");
      assert.equal(
        (await tickets(ids.a, held))[1].code,
        oldCredentials[1].code,
      );
      const racer = await care(ids.a, held);
      const results = await Promise.allSettled([
        rpc(
          ids.a,
          "request_refund",
          refundArgs(held, racer, [racer.options[1]]),
        ),
        signIn(ids.host, f, session, oldCredentials[1].code),
      ]);
      assert.equal(results[1].status, "fulfilled");
      if (results[0].status === "fulfilled") {
        assert.equal(results[1].value.status, "invalid");
        await receiveRefund(results[0].value, "succeeded");
      } else {
        assert(conflict(results[0].reason));
        assert.equal(results[1].value.status, "accepted");
      }
      assert.equal((await tickets(ids.a, held))[2].status, "valid");
      assert.equal(
        (
          await owner.query(
            "select amount_minor::int from public.payment_attempts where id=$1",
            [payment.id],
          )
        ).rows[0].amount_minor,
        70000,
      );
    },
  );

  await check("Sprint 3 legacy review and zero-paid cancellation", async () => {
    const f = await fixture("Legacy policy review");
    const held = await gaHold(ids.a, f);
    await receivePayment(await start(ids.a, held));
    await owner.query(
      "update public.bookings set accepted_refund_policy=null where id=$1",
      [held.id],
    );
    assert.match((await care(ids.a, held)).options[0].reason, /legacy/);
    assert.equal(
      (await rpc(ids.a, "request_legacy_review", [held.id])).legacy_state,
      "pending",
    );
    await assert.rejects(
      rpc(ids.other, "review_legacy_refund", [
        held.id,
        "approved",
        24,
        100,
        "Verified terms",
      ]),
      forbidden,
    );
    const reviewed = await rpc(ids.admin, "review_legacy_refund", [
      held.id,
      "approved",
      24,
      0,
      "Historical policy allowed cancellation without repayment.",
    ]);
    assert.equal(reviewed.decided_by, ids.admin);
    const quote = await care(ids.a, held);
    const canceled = await rpc(
      ids.a,
      "request_refund",
      refundArgs(held, quote, quote.options),
    );
    assert.equal(canceled.state, "succeeded");
    assert.equal(canceled.provider, "none");
    assert.equal(canceled.amount_minor, 0);
    assert.equal((await tickets(ids.a, held))[0].code, "");
  });

  await check(
    "Sprint 3 single-session cancellation, late success and scoped refunds",
    async () => {
      const f = await fixture("Cancellation scope", 2);
      const [first, second] = f.sessions;
      const a = await gaHold(ids.a, f);
      await receivePayment(await start(ids.a, a));
      const aTicket = (await tickets(ids.a, a))[0];
      const late = await start(ids.b, await gaHold(ids.b, f));
      const unaffected = await gaHold(ids.b, f, 1, second);
      await receivePayment(await start(ids.b, unaffected));
      const queue = await rpc(ids.admin, "join_waitlist", [
        first,
        f.category,
        1,
      ]);
      const args = await schedule(f, first, "cancel");
      await assert.rejects(
        rpc(ids.other, "change_schedule", args),
        unavailable,
      );
      await rpc(ids.host, "change_schedule", args);
      await rpc(ids.host, "change_schedule", args);
      assert.equal((await availability(first)).canceled, true);
      assert.equal((await availability(second)).eligible, true);
      const cancellationDate = await rpc(null, "search_events", [
        "Cancellation scope",
        "",
        "",
        "2099-11-22",
        1,
      ]);
      const unaffectedDate = await rpc(null, "search_events", [
        "Cancellation scope",
        "",
        "",
        "2099-11-23",
        1,
      ]);
      assert.equal(cancellationDate.total, 0);
      assert.equal(unaffectedDate.total, 1);
      assert.equal((await receivePayment(late)).result, "reconciliation");
      assert.equal(
        (await signIn(ids.host, f, first, aTicket.code)).status,
        "invalid",
      );
      assert.equal((await tickets(ids.b, unaffected))[0].status, "valid");
      assert.equal(
        (await rpc(ids.admin, "list_waitlist", [1, queue.id]))[0].state,
        "closed",
      );
      await assert.rejects(gaHold(ids.b, f), conflict);
      assert.equal((await gaHold(ids.a, f, 1, second)).state, "pending");
      const quote = await care(ids.a, a);
      assert.equal(quote.mode, "organizer_cancel");
      assert.equal(quote.options[0].refund_minor, 25000);
    },
  );

  await check(
    "Sprint 3 competing reschedule decisions, same seat and superseded credentials",
    async () => {
      const f = await fixture("Reschedule with seat");
      const show = f.sessions[0];
      const ownerBooking = await hold(ids.a, show, [f.seat]);
      await receivePayment(await start(ids.a, ownerBooking));
      const secondBooking = await gaHold(ids.b, f);
      await receivePayment(await start(ids.b, secondBooking));
      const originals = [
        await tickets(ids.a, ownerBooking),
        await tickets(ids.b, secondBooking),
      ];
      await rpc(
        ids.host,
        "change_schedule",
        await schedule(f, show, "reschedule", "2099-11-25T06:00:00Z"),
      );
      const quote = await care(ids.a, ownerBooking);
      assert.equal(quote.schedule.decision, "pending");
      assert.notEqual(quote.original_start, quote.effective_start);
      assert.equal(
        (await signIn(ids.host, f, show, originals[0][0].code)).status,
        "invalid",
      );
      await assert.rejects(hold(ids.b, show, [f.seat]), conflict);

      const args = refundArgs(ownerBooking, quote, quote.options);
      const outcomes = await Promise.allSettled([
        rpc(ids.a, "accept_reschedule", [ownerBooking.id, quote.schedule.id]),
        rpc(ids.a, "request_refund", args),
      ]);
      assert.equal(
        outcomes.filter((item) => item.status === "fulfilled").length,
        1,
      );
      assert(
        conflict(outcomes.find((item) => item.status === "rejected").reason),
      );
      if (outcomes[0].status === "fulfilled") {
        assert.equal(outcomes[0].value.schedule.decision, "accepted");
        const revised = (await tickets(ids.a, ownerBooking))[0];
        assert.equal(revised.label, originals[0][0].label);
        assert.notEqual(revised.code, originals[0][0].code);
        assert.equal(
          (await signIn(ids.host, f, show, revised.code)).status,
          "accepted",
        );
      } else {
        assert.equal(
          (await care(ids.a, ownerBooking)).schedule.decision,
          "declined",
        );
        assert.equal(
          (await receiveRefund(outcomes[1].value, "succeeded")).state,
          "succeeded",
        );
      }
      const otherQuote = await care(ids.b, secondBooking);
      assert.equal(otherQuote.schedule.decision, "pending");
      assert.equal(
        (
          await rpc(ids.b, "accept_reschedule", [
            secondBooking.id,
            otherQuote.schedule.id,
          ])
        ).schedule.decision,
        "accepted",
      );
      assert.notEqual(
        (await tickets(ids.b, secondBooking))[0].code,
        originals[1][0].code,
      );
    },
  );

  for (const kind of ["numbered", "GA"]) {
    await check(
      `Sprint 3 ${kind} waitlist beats a competing buyer and hands off an expired offer`,
      async () => {
        const f = await fixture(
          `${kind} waitlist capacity`,
          kind === "numbered" ? 1 : 2,
        );
        const session = f.sessions[0];
        const category = kind === "numbered" ? f.numbered : f.category;
        const buy = (user, quantity) =>
          kind === "numbered"
            ? hold(user, session, [f.seat])
            : gaHold(user, f, quantity);
        const blocker = await buy(ids.other, 1);
        let olderLarge;
        if (kind === "GA") {
          const paid = await buy(ids.other, 1);
          await receivePayment(await start(ids.other, paid));
          olderLarge = await rpc(ids.host, "join_waitlist", [
            session,
            category,
            2,
          ]);
        }
        const join = (user) =>
          rpc(user, "join_waitlist", [session, category, 1]);
        const first = await join(ids.a);
        assert.equal((await join(ids.a)).id, first.id);
        const next = await join(ids.b);
        const ownEntry = async (user, id) =>
          (await rpc(user, "list_waitlist", [1, id]))[0];
        assert.equal(await ownEntry(ids.b, first.id), undefined);
        await assert.rejects(
          rpc(ids.b, "respond_to_waitlist", [first.id, "accept"]),
          unavailable,
        );
        await rpc(ids.other, "reservation", [blocker.id, true]);
        assert.equal((await ownEntry(ids.a, first.id)).state, "offered");
        if (olderLarge)
          assert.equal(
            (await ownEntry(ids.host, olderLarge.id)).state,
            "queued",
          );
        const old = (
          await owner.query(
            "select booking_id from private.waitlist_entries where id=$1",
            [first.id],
          )
        ).rows[0].booking_id;
        await owner.query(
          "update public.bookings set expires_at=clock_timestamp()-interval '1 second' where id=$1",
          [old],
        );
        await owner.query(
          "update private.waitlist_entries set deadline=clock_timestamp()-interval '1 second' where id=$1",
          [first.id],
        );
        const competing = await Promise.allSettled([
          privileged("run_waitlist_sweep", [50]),
          privileged("run_waitlist_sweep", [50]),
          buy(ids.admin, 1),
        ]);
        assert.equal(competing[0].status, "fulfilled");
        assert.equal(competing[1].status, "fulfilled");
        assert.equal(competing[2].status, "rejected");
        assert(conflict(competing[2].reason));
        assert.equal(
          (await rpc(ids.a, "respond_to_waitlist", [first.id, "accept"])).state,
          "expired",
        );
        const offered = await ownEntry(ids.b, next.id);
        assert.equal(offered.state, "offered");
        const [accepted, retry] = await Promise.all([
          rpc(ids.b, "respond_to_waitlist", [next.id, "accept"]),
          rpc(ids.b, "respond_to_waitlist", [next.id, "accept"]),
        ]);
        assert.equal(accepted.booking_id, retry.booking_id);
        assert.equal(accepted.deadline, offered.deadline);
        const booking = await rpc(ids.b, "reservation", [
          accepted.booking_id,
          false,
        ]);
        assert.equal(booking.expires_at, offered.deadline);
        assert.equal(
          (await receivePayment(await start(ids.b, booking))).result,
          "confirmed",
        );
      },
    );
  }

  await check(
    "Sprint 3 notification dedupe, interruption, backoff, suppression and ownership",
    async () => {
      const f = await fixture("Notification delivery");
      const booking = await gaHold(ids.a, f);
      const attempt = await start(ids.a, booking);
      const reference = randomUUID();
      await receivePayment(attempt, reference);
      await receivePayment(attempt, reference);
      const ownerJob = (
        await owner.query(
          "select id from private.notification_jobs where booking_id=$1 and kind='purchase'",
          [booking.id],
        )
      ).rows;
      assert.equal(ownerJob.length, 1);
      const job = ownerJob[0].id;
      await owner.query("begin");
      try {
        await owner.query("select public.deliver_notices(100)");
        assert.equal(
          (
            await owner.query(
              "select count(*)::int n from private.notification_inbox where job_id=$1",
              [job],
            )
          ).rows[0].n,
          1,
        );
      } finally {
        await owner.query("rollback");
      }
      assert.equal(
        (
          await owner.query(
            "select count(*)::int n from private.notification_inbox where job_id=$1",
            [job],
          )
        ).rows[0].n,
        0,
      );

      await owner.query(`create function private.test_notice_delay() returns trigger language plpgsql as $$
      begin if new.job_id = '${job}'::uuid then raise exception 'test retry'; end if; return new; end; $$;
      create trigger test_notice_delay before insert on private.notification_inbox for each row execute function private.test_notice_delay();`);
      await privileged("deliver_notices", [100]);
      const delayed = (
        await owner.query(
          "select attempts, run_at > clock_timestamp() as backed_off from private.notification_jobs where id=$1",
          [job],
        )
      ).rows[0];
      assert.deepEqual(delayed, { attempts: 1, backed_off: true });
      await owner.query(
        "drop trigger test_notice_delay on private.notification_inbox; drop function private.test_notice_delay()",
      );
      await owner.query(
        "update private.notification_jobs set run_at=clock_timestamp() where id=$1",
        [job],
      );
      await Promise.all([
        privileged("deliver_notices", [100]),
        privileged("deliver_notices", [100]),
      ]);
      assert.equal(
        (
          await owner.query(
            "select count(*)::int n from private.notification_inbox where job_id=$1",
            [job],
          )
        ).rows[0].n,
        1,
      );
      await assert.rejects(rpc(ids.b, "read_notification", [job]), unavailable);
      assert((await rpc(ids.a, "read_notification", [job])).read_at);
      assert(
        !(await rpc(ids.b, "notification_inbox", [1])).some(
          (notice) => notice.id === job,
        ),
      );
      await assert.rejects(
        rpc(ids.other, "post_purchase_review", [1]),
        forbidden,
      );
      await assert.rejects(
        as(ids.a, "select * from private.notification_jobs"),
        forbidden,
      );

      await rpc(
        ids.host,
        "change_schedule",
        await schedule(f, f.sessions[0], "cancel"),
      );
      const reminder = (
        await owner.query(
          "select state from private.notification_jobs where booking_id=$1 and kind='reminder'",
          [booking.id],
        )
      ).rows[0];
      assert.equal(reminder.state, "suppressed");
      await privileged("deliver_notices", [100]);
      assert(
        (await rpc(ids.a, "notification_inbox", [1])).some(
          (notice) =>
            notice.kind === "cancellation" && notice.booking_id === booking.id,
        ),
      );

      const latest = await gaHold(ids.a, f, 1, f.sessions[1]);
      await receivePayment(await start(ids.a, latest));
      const failedJob = (
        await owner.query(
          "select id from private.notification_jobs where booking_id=$1 and kind='purchase'",
          [latest.id],
        )
      ).rows[0].id;
      await owner.query(`create function private.test_notice_failure() returns trigger language plpgsql as $$
        begin if new.job_id = '${failedJob}'::uuid then raise exception 'test terminal failure'; end if; return new; end; $$;
        create trigger test_notice_failure before insert on private.notification_inbox
        for each row execute function private.test_notice_failure();`);
      for (let attempt = 0; attempt < 5; attempt++) {
        await owner.query(
          "update private.notification_jobs set run_at=clock_timestamp() where id=$1",
          [failedJob],
        );
        await privileged("deliver_notices", [100]);
      }
      await owner.query(
        "drop trigger test_notice_failure on private.notification_inbox; drop function private.test_notice_failure()",
      );
      const terminal = (
        await rpc(ids.admin, "post_purchase_review", [1])
      ).notification_failures.find((job) => job.id === failedJob);
      assert.equal(terminal?.attempts, 5);
      assert(
        !(await rpc(ids.a, "notification_inbox", [1])).some(
          (notice) => notice.id === failedJob,
        ),
      );
    },
  );
}
