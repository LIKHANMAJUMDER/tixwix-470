import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function verifyCheckout({
  owner,
  rpc,
  as,
  ids,
  hold,
  check,
  event,
  session,
  second,
  seats,
  input,
}) {
  const promoData = {
    code: "FARE10",
    kind: "percent",
    value: 10,
    starts_at: "2000-01-01T00:00:00Z",
    ends_at: "2099-12-25T00:00:00+06:00",
    minimum_subtotal_minor: 0,
    usage_limit: null,
    per_customer_limit: null,
    enabled: true,
  };
  const savePromo = (
    data,
    actor = ids.host,
    existing = null,
    eventId = event.id,
  ) =>
    rpc(actor, "save_promo", [
      eventId,
      existing?.id ?? null,
      existing?.version ?? null,
      JSON.stringify({ ...promoData, ...data }),
    ]);
  const apply = (user, booking, code) =>
    rpc(user, "apply_checkout_promo", [booking.id, code]);
  const start = (user, booking, key = randomUUID()) =>
    rpc(user, "begin_demo_payment", [
      booking.id,
      key,
      booking.quote_version,
      booking.refund_policy.id,
    ]);
  const get = (user, booking, release = false) =>
    rpc(user, "reservation", [booking.id, release]);
  const tickets = (user, booking) => rpc(user, "booking_tickets", [booking.id]);
  const checkIn = (user, selectedEvent, show, code) =>
    rpc(user, "check_in_ticket", [selectedEvent, show, code]);
  const receive = async (
    attempt,
    outcome,
    overrides = {},
    role = "service_role",
  ) => {
    const {
      ref = randomUUID(),
      booking = attempt.booking_id,
      amount = attempt.amount_minor,
      currency = attempt.currency,
    } = overrides;
    return (
      await as(
        null,
        "select public.record_demo_callback($1,$2,$3,$4,$5,$6) result",
        [ref, attempt.id, booking, amount, currency, outcome],
        role,
      )
    )[0].result;
  };
  const unavailable = (e) => e.code === "PT422";
  const occupied = (e) => e.code === "PT409";
  const forbidden = (e) => e.code === "42501";
  const countRows = async (sql, args) =>
    (await owner.query(sql, args)).rows[0].n;
  const past = "2001-01-01T00:00:00Z";
  const ga = (
    await owner.query(
      "insert into public.event_ticket_categories(event_id,name,price_minor,capacity) values($1,'Floor admission',12501,4) returning id",
      [event.id],
    )
  ).rows[0].id;
  const gaBooking = await hold(
    ids.a,
    session,
    [],
    [{ category_id: ga, quantity: 3 }],
  );
  const ownedOtherEvent = (
    await as(ids.other, "select * from public.save_event(null,null,$1)", [
      JSON.stringify(input),
    ])
  )[0];
  let fare;
  let quoted;
  await check(
    "event-scoped promo management and checkout eligibility",
    async () => {
      fare = await savePromo({ per_customer_limit: 1 });
      await savePromo({
        code: "FINAL",
        kind: "fixed",
        value: 1000,
        usage_limit: 1,
      });
      await savePromo({ code: "FUTURE", starts_at: "2099-01-01T00:00:00Z" });
      await savePromo({ code: "PAST", ends_at: past });
      await savePromo({ code: "UNDER", minimum_subtotal_minor: 100_000 });
      await savePromo({ code: "OFF", enabled: false });
      await savePromo({ code: "FULL", kind: "fixed", value: 100_000 });
      const foreign = await savePromo(
        { code: "FOREIGN" },
        ids.admin,
        null,
        ownedOtherEvent.id,
      );
      await assert.rejects(
        savePromo({ code: "PRIVATE" }, ids.other),
        forbidden,
      );
      await assert.rejects(
        rpc(ids.other, "list_promos", [event.id]),
        forbidden,
      );
      await assert.rejects(
        savePromo(foreign, ids.host, foreign, event.id),
        occupied,
      );
      assert.equal((await rpc(ids.admin, "list_promos", [event.id])).length, 7);
      for (const code of ["FOREIGN", "FUTURE", "PAST", "UNDER", "OFF"])
        await assert.rejects(apply(ids.a, gaBooking, code), unavailable);
      quoted = await apply(ids.a, gaBooking, " fare10 ");
      assert.equal(quoted.subtotal_minor, 37_503);
      assert.equal(quoted.discount_minor, 3_750);
      assert.equal(quoted.total_minor, 33_753);
      const removed = await apply(ids.a, gaBooking, null);
      assert.equal(removed.total_minor, 37_503);
      quoted = await apply(ids.a, removed, fare.code);
      await assert.rejects(start(ids.a, removed), occupied);
      await assert.rejects(
        apply(ids.b, gaBooking, fare.code),
        (e) => e.code === "P0002",
      );
      assert.deepEqual(await tickets(ids.a, gaBooking), []);
    },
  );

  const competitors = [
    { user: ids.a, booking: await hold(ids.a, session, [seats[3].id]) },
    { user: ids.b, booking: await hold(ids.b, second, [seats[3].id]) },
  ];
  let winner;
  let loser;
  await check(
    "exactly one connection reserves the final campaign use across sessions",
    async () => {
      for (const customer of competitors)
        customer.booking = await apply(
          customer.user,
          customer.booking,
          "FINAL",
        );
      const outcomes = await Promise.allSettled(
        competitors.map((c) => start(c.user, c.booking)),
      );
      assert.equal(outcomes.filter((r) => r.status === "fulfilled").length, 1);
      const index = outcomes.findIndex((r) => r.status === "fulfilled");
      const rejected = outcomes[1 - index];
      assert.equal(rejected.reason.code, "PT422");
      assert.match(rejected.reason.message, /All uses/);
      winner = { ...competitors[index], attempt: outcomes[index].value };
      loser = competitors[1 - index];
      await assert.rejects(
        apply(loser.user, loser.booking, "FINAL"),
        unavailable,
      );
    },
  );

  await check(
    "release and expiry free promo claims; late success cannot reclaim inventory",
    async () => {
      assert.equal(
        (await get(winner.user, winner.booking, true)).state,
        "canceled",
      );
      assert.equal(
        (await receive(winner.attempt, "succeeded")).reason,
        "hold_released",
      );
      const attempt = await start(loser.user, loser.booking);
      await owner.query(
        "update public.bookings set expires_at=$1 where id=$2",
        [past, loser.booking.id],
      );
      const replacement = await hold(winner.user, loser.booking.session_id, [
        seats[3].id,
      ]);
      const receipt = await receive(attempt, "succeeded");
      assert.equal(receipt.result, "reconciliation");
      assert.equal(receipt.reason, "hold_expired");
      assert.equal(
        (await get(loser.user, loser.booking)).reconciliation.reference,
        receipt.reference,
      );
      assert.equal((await get(winner.user, replacement)).state, "pending");
      await assert.rejects(
        hold(loser.user, loser.booking.session_id, [seats[3].id]),
        occupied,
      );
      assert.deepEqual(await tickets(loser.user, loser.booking), []);
      assert.equal(
        await countRows(
          "select count(*)::int n from public.promo_redemptions where state='released' and attempt_id=any($1)",
          [[winner.attempt.id, attempt.id]],
        ),
        2,
      );
      const third = await hold(loser.user, loser.booking.session_id, [
        seats[4].id,
      ]);
      const reclaimed = await start(
        loser.user,
        await apply(loser.user, third, "FINAL"),
      );
      // Independently close an attempt while the original booking still has time.
      await owner.query(
        "update public.payment_attempts set expires_at=$1 where id=$2",
        [past, reclaimed.id],
      );
      const stillHeld = await get(loser.user, third);
      assert.equal(stillHeld.state, "pending");
      assert.equal(stillHeld.payment.state, "expired");
      const retry = await start(loser.user, stillHeld);
      assert.notEqual(retry.id, reclaimed.id);
      await get(loser.user, third, true);
      await get(winner.user, replacement, true);
    },
  );

  let retry;
  let issued;
  await check(
    "payment attempts carry a fixed quote; amount, currency and actor are verified",
    async () => {
      const key = randomUUID();
      const [attempt, replay] = await Promise.all([
        start(ids.a, quoted, key),
        start(ids.a, quoted, key),
      ]);
      assert.deepEqual(replay, attempt);
      await assert.rejects(start(ids.b, quoted), (e) => e.code === "P0002");
      await assert.rejects(
        rpc(ids.b, "playable_demo_payment", [quoted.id, attempt.id]),
        (e) => e.code === "P0002",
      );
      await assert.rejects(
        receive(attempt, "succeeded", {}, "authenticated"),
        forbidden,
      );
      await assert.rejects(
        receive(attempt, "succeeded", {}, "anon"),
        forbidden,
      );
      await assert.rejects(
        receive(attempt, "succeeded", { booking: randomUUID() }),
        (e) => e.code === "P0002",
      );
      const wrongAmount = await receive(attempt, "succeeded", {
        amount: attempt.amount_minor + 1,
      });
      assert.equal(wrongAmount.reason, "amount_mismatch");
      const wrongCurrency = await receive(attempt, "succeeded", {
        currency: "USD",
      });
      assert.equal(wrongCurrency.reason, "currency_mismatch");
      const pending = await get(ids.a, quoted);
      assert.equal(pending.state, "pending");
      assert.equal(pending.payment.state, "pending");
      assert.deepEqual(await tickets(ids.a, gaBooking), []);
      assert.equal((await receive(attempt, "failed")).result, "failed");
      const failed = await get(ids.a, gaBooking);
      assert.equal(failed.state, "pending");
      assert.equal(failed.payment.state, "failed");
      assert.equal(failed.expires_at, quoted.expires_at);
      assert.equal((await start(ids.a, quoted, key)).state, "failed");
      retry = await start(ids.a, failed);
      assert.notEqual(retry.id, attempt.id);
      assert.equal(retry.amount_minor, quoted.total_minor);
      assert.equal(retry.expires_at, quoted.expires_at);
    },
  );

  await check(
    "ticket-issuance failure rolls back the payment, history and redemption",
    async () => {
      await owner.query(`
      create function public.fail_ticket_fixture() returns trigger language plpgsql as $$
      begin raise exception 'ticket fixture failure'; end; $$;
      create trigger fail_ticket_fixture before insert on public.tickets
      for each row execute function public.fail_ticket_fixture();
    `);
      const receiptRef = randomUUID();
      try {
        await assert.rejects(
          receive(retry, "succeeded", { ref: receiptRef }),
          /ticket fixture failure/,
        );
        assert.deepEqual(await tickets(ids.a, quoted), []);
        assert.equal((await get(ids.a, quoted)).payment.state, "pending");
        assert.equal(
          await countRows(
            "select count(*)::int n from public.payment_receipts where provider_event_id=$1",
            [receiptRef],
          ),
          0,
        );
        assert.equal(
          await countRows(
            "select count(*)::int n from public.promo_redemptions where attempt_id=$1 and state='reserved'",
            [retry.id],
          ),
          1,
        );
        assert.equal(
          await countRows(
            "select count(*)::int n from public.booking_history where booking_id=$1 and state='confirmed'",
            [quoted.id],
          ),
          0,
        );
      } finally {
        await owner.query(
          "drop trigger fail_ticket_fixture on public.tickets; drop function public.fail_ticket_fixture()",
        );
      }
    },
  );

  await check(
    "verified duplicate and competing successes preserve one quote, redemption and ticket set",
    async () => {
      fare = await savePromo(
        { code: fare.code, per_customer_limit: 1, value: 15, enabled: false },
        ids.host,
        fare,
      );
      await assert.rejects(apply(ids.a, quoted, null), occupied);
      const ref = randomUUID();
      const [first, duplicate, extra] = await Promise.all([
        receive(retry, "succeeded", { ref }),
        receive(retry, "succeeded", { ref }),
        receive(retry, "succeeded"),
      ]);
      assert.deepEqual(first, duplicate);
      assert.deepEqual([first.result, extra.result].sort(), [
        "confirmed",
        "reconciliation",
      ]);
      assert.equal(
        (first.result === "reconciliation" ? first : extra).reason,
        "already_paid",
      );
      await assert.rejects(receive(retry, "failed", { ref }), occupied);
      assert.equal((await receive(retry, "failed")).result, "ignored");
      const confirmed = await get(ids.a, quoted);
      assert.equal(confirmed.state, "confirmed");
      assert.equal(confirmed.total_minor, 33_753);
      assert.equal(confirmed.payment.amount_minor, 33_753);
      assert.equal(confirmed.expires_at, quoted.expires_at);
      assert.equal(
        await countRows(
          "select count(*)::int n from public.booking_history where booking_id=$1 and state='confirmed'",
          [quoted.id],
        ),
        1,
      );
      assert.equal(
        await countRows(
          "select count(*)::int n from public.promo_redemptions where attempt_id=$1 and state='redeemed'",
          [retry.id],
        ),
        1,
      );
      issued = await tickets(ids.a, quoted);
      assert.equal(issued.length, 3);
      assert.equal(new Set(issued.map((t) => t.code)).size, 3);
      assert.ok(
        issued.every(
          (t) =>
            t.event_title === input.title && t.venue_name === input.venue_name,
        ),
      );
      assert.deepEqual(await tickets(ids.a, quoted), issued);
      await assert.rejects(tickets(ids.b, quoted), (e) => e.code === "P0002");
      await assert.rejects(
        rpc(ids.b, "owned_ticket", [issued[0].id]),
        (e) => e.code === "P0002",
      );
      await assert.rejects(
        as(ids.a, "select * from public.tickets"),
        forbidden,
      );
      assert.deepEqual(
        await rpc(ids.a, "owned_ticket", [issued[0].id]),
        issued[0],
      );
      assert.equal(
        (await rpc(ids.a, "confirmed_bookings", [1]))[0].id,
        quoted.id,
      );
      assert.deepEqual(await rpc(ids.b, "confirmed_bookings", [1]), []);
      await assert.rejects(
        rpc(ids.host, "reconciliation_queue", [1]),
        forbidden,
      );
      const records = await rpc(ids.admin, "reconciliation_queue", [1]);
      assert.equal(records.length, 5);
      assert.ok(
        records.some(
          (entry) =>
            entry.reason === "already_paid" &&
            entry.booking_state === "confirmed",
        ),
      );
    },
  );

  let seatBooking;
  let show;
  await check(
    "campaign edits require a fresh quote; lifetime per-customer limit and zero payment",
    async () => {
      fare = await savePromo({ per_customer_limit: 1 }, ids.admin, fare);
      show = (
        await owner.query(
          "insert into public.event_sessions(event_id,starts_at,ends_at) values($1,'2099-12-22','2099-12-23') returning id",
          [event.id],
        )
      ).rows[0].id;
      const held = await hold(ids.a, show, [seats[3].id]);
      await assert.rejects(
        apply(ids.a, held, fare.code),
        (e) => unavailable(e) && /per-customer/.test(e.message),
      );
      let edited = await savePromo({ code: "CHANGE", value: 25 });
      const beforeEdit = await apply(ids.a, held, edited.code);
      edited = await savePromo(
        { code: edited.code, value: 10 },
        ids.host,
        edited,
      );
      await assert.rejects(
        start(ids.a, beforeEdit),
        (e) => occupied(e) && /campaign changed/.test(e.message),
      );
      assert.equal((await apply(ids.a, held, edited.code)).total_minor, 45_000);
      seatBooking = await apply(ids.a, held, "FULL");
      assert.equal(seatBooking.discount_minor, 50_000);
      assert.equal(seatBooking.total_minor, 0);
      const attempt = await start(ids.a, seatBooking);
      assert.equal(attempt.amount_minor, 0);
      assert.equal((await receive(attempt, "succeeded")).result, "confirmed");
    },
  );

  await check(
    "confirmed GA and numbered seats stay allocated after their hold deadlines",
    async () => {
      await owner.query(
        "update public.bookings set expires_at=$1 where id=any($2)",
        [past, [seatBooking.id, gaBooking.id]],
      );
      assert.equal((await get(ids.a, seatBooking, true)).state, "confirmed");
      assert.equal((await get(ids.a, gaBooking, true)).state, "confirmed");
      const available = await rpc(null, "session_availability", [show]);
      assert.equal(
        available.seats.find((seat) => seat.id === seats[3].id).available,
        false,
      );
      await assert.rejects(hold(ids.b, show, [seats[3].id]), occupied);
      const floor = await rpc(null, "session_availability", [session]);
      assert.equal(
        floor.categories.find((category) => category.id === ga).remaining,
        1,
      );
      await assert.rejects(
        hold(ids.b, session, [], [{ category_id: ga, quantity: 2 }]),
        occupied,
      );
      await assert.rejects(
        owner.query(
          "update public.event_ticket_categories set capacity=2 where id=$1",
          [ga],
        ),
        occupied,
      );
      await assert.rejects(
        owner.query(
          "update public.event_sessions set starts_at=starts_at+interval '1 hour' where id=$1",
          [show],
        ),
        occupied,
      );
      await assert.rejects(
        owner.query(
          "update public.event_venues set name='Another venue' where event_id=$1",
          [event.id],
        ),
        occupied,
      );
      const single = await hold(
        ids.b,
        session,
        [],
        [{ category_id: ga, quantity: 1 }],
      );
      await get(ids.b, single, true);
      assert.equal(
        (await rpc(null, "session_availability", [session])).categories.find(
          (category) => category.id === ga,
        ).remaining,
        1,
      );
    },
  );

  await check(
    "correct ticket, session and operator are required; simultaneous check-ins record one admission",
    async () => {
      const [ticket, uncanceled, canceled] = issued;
      assert.equal(
        (await checkIn(ids.host, event.id, second, ticket.code)).status,
        "wrong_session",
      );
      await assert.rejects(
        checkIn(ids.other, event.id, session, ticket.code),
        forbidden,
      );
      await assert.rejects(
        checkIn(ids.a, event.id, session, ticket.code),
        forbidden,
      );
      assert.deepEqual(
        (await rpc(ids.host, "admission_events", [])).map((e) => e.id),
        [event.id],
      );
      assert.equal((await rpc(ids.admin, "admission_events", [])).length, 2);
      const manual = ticket.code.toLowerCase().match(/.{4}/g).join("-");
      const scans = await Promise.all([
        checkIn(ids.host, event.id, session, manual),
        checkIn(ids.admin, event.id, session, ticket.code),
      ]);
      assert.deepEqual(scans.map((r) => r.status).sort(), [
        "accepted",
        "already_checked_in",
      ]);
      assert.equal(scans[0].checked_in_at, scans[1].checked_in_at);
      const audit = (
        await owner.query(
          "select * from public.ticket_check_ins where ticket_id=$1",
          [ticket.id],
        )
      ).rows;
      assert.equal(audit.length, 1);
      assert.equal(audit[0].session_id, session);
      assert.equal(
        audit[0].operator_id,
        scans[0].status === "accepted" ? ids.host : ids.admin,
      );
      assert.equal(
        (await checkIn(ids.host, event.id, session, uncanceled.code)).status,
        "accepted",
      );
      await owner.query(
        "update public.tickets set status='canceled' where id=$1",
        [canceled.id],
      );
      assert.equal(
        (await checkIn(ids.host, event.id, session, canceled.code)).status,
        "invalid",
      );
      assert.equal(
        (await checkIn(ids.host, event.id, session, "bad-code")).status,
        "invalid",
      );
    },
  );
}
