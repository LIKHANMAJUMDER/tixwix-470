# Sprint 3, Division 1 · post-purchase operations

Applies after the [Sprint 2 checkout and admission migration](sprint-2-division-2.md). This handoff covers F13–F16.

| Feature | Normal entry point |
| --- | --- |
| F13 · Cancellations and refunds | **My account → My tickets → View tickets → Changes and refunds** |
| F14 · Session and event operations | **My Events → Event → Schedule and refund policy** |
| F15 · Waitlist and timed offers | **Public event → Choose your tickets → Join waitlist**, then **My account → My waitlist** |
| F16 · Notifications and reminders | **My account → Notifications** |
| Authorized reviews | **Payment reconciliation → Refund and notification review** |

## Migration and local setup

Apply `20261204044758_post_purchase.sql` to a local or isolated Supabase stack after `20261203110620_checkout_admission.sql`. Use the environment setup and `scripts/seed-reservation-demo.mjs` command in the [checkout handoff](sprint-2-division-2.md). The demo script creates fresh accounts, an owned published event, two sessions, numbered seats and five general-admission tickets per session. It writes credentials to ignored `.qa` files. Use separate browser profiles for the two buyers, host and administrator.

Default policy terms are 100% of each unused admission's net BDT payment at least 24 hours before the effective start. The cutoff is inclusive. Once the session starts, ordinary voluntary cancellation is unavailable. The demo default is labeled at checkout. A host saves a new event-specific version for future purchases. A database operator can supersede the global demo defaults by inserting a higher `version` with a null `event_id` in `private.refund_policies`. Change `offer_minutes` or `reminder_hours` in the isolated database's `private.post_purchase_settings` row to configure the ten-minute offer and 24-hour reminder defaults. Existing offer deadlines and enqueued reminder times remain fixed.

The successful payment attempt captures the exact displayed policy ID and terms, and the booking keeps that snapshot. Refunds allocate the original net payment by admission price weight using cumulative integer rounding. For three BDT 250 admissions and a BDT 50 discount, the allocation is BDT 233.33, 233.33 and 233.34. Legacy policy reviews record the customer's request and an administrator's decision, terms, reason and timestamp. Approved terms enable a fresh quote. Organizer cancellations and declined reschedules provide full net refunds for unused admissions independently of the voluntary cutoff or legacy snapshot.

Refund requests and signed provider outcomes have separate retry references. Processing and uncertain refunds keep the selected admissions allocated and disable their credentials. Success cancels only those admissions and makes inventory available. Definitive failure restores otherwise usable credentials. Following a declined reschedule, the original session entitlement remains unavailable and the owner can retry the refund. Administrator reconciliation requires a final provider reference and a review note.

The host actions keep the event in its existing publication state. An event-wide reschedule offsets each eligible session by the same interval from the first session's new start. A cancellation closes affected pending holds and waitlist entries. The late-payment callback records successful payments for reconciliation. A reschedule closes affected unpaid holds, requeues unaccepted offers at their existing priority and holds all paid seat/GA allocations in the same session. The old credential is invalidated. The owner can accept that same allocation with a new credential, or decline for a full refund on all remaining unused admissions. Other sessions continue under their own schedules.

The database locks the parent event before changing inventory, admissions or refund state. An eligible waitlist entry receives a pending hold immediately under that lock on release. A request that cannot be filled in full keeps its original priority. Numbered offers allocate the first free seats in row/seat order for the selected category. Accepting an offer activates its existing checkout and original deadline. Expiry or decline frees the allocation for the next eligible request.

## Notification worker

Delivery is to the owner's in-app inbox. The repository has no configured transactional email or SMS transport. Inbox rows, job state and attempt history truthfully record the in-app delivery. Confirmation jobs are created in the payment transaction with the other business changes. Delivery rechecks reminders and offers under the event lock. The worker suppresses expired offers, canceled reminders, and stale schedule revisions. On reschedule, a new reminder is scheduled when the buyer accepts. Failures retry at 30, 60, 120 and 240 seconds, then the fifth failure appears in the administrator's review queue.

Set a server-only `TIXWIX_WORKER_SERVICE_KEY` for the same isolated Supabase project as the app URL and run one bounded sweep and delivery batch:

```powershell
npm run worker:post-purchase
```

For the existing Vercel/Supabase architecture, schedule the two bounded functions in the database via Supabase Cron. If Cron is enabled on the intended environment, run the following as the database owner through its SQL editor. Use this only when deploying the worker schedule deliberately.

```sql
select cron.schedule('tixwix-waitlist', '* * * * *', 'select public.run_waitlist_sweep(50)');
select cron.schedule('tixwix-notifications', '* * * * *', 'select public.deliver_notices(50)');
```

You can run the same functions as database owner against a loopback test database from a SQL client. Both actions skip busy event locks and are safe to run concurrently.

## Faculty demo

1. As host, open the seeded event's **Promo campaigns** and create a fixed BDT 50 code, valid today. Keep the demo refund policy or save the intended policy version under **Schedule and refund policy**.
2. As buyer A, open the first public session, reserve three general-admission admissions, apply the promo, accept the displayed refund policy, and simulate success on the BDT 700 payment.
3. As buyer B, select the same session, choose **General admission** in the waitlist form, enter three, and join. Two units are free so the three-admission request queues. Visit **My waitlist** to confirm.
4. In buyer A's **Changes and refunds**, select only admission 1, review the BDT 233.33 estimate and confirm. Simulate success. Two original QR credentials remain usable. The released unit combines with the two free units to make the waitlist offer.
5. As buyer B, refresh **My waitlist** and accept the offer before its displayed Dhaka deadline. Reload checkout to verify it keeps the same deadline. Accept the refund policy and complete payment. For an expiry rehearsal, use the native tests or configure a one-minute demo offer before creating the offer and let it expire.
6. As host, reschedule the first session only. Enter a revised date and time and a reason, review the affected admissions, and confirm. The second session remains bookable. A's old credentials now fail check-in. From booking details, A accepts the revised session, sees the effective time, and downloads the new credentials.
7. B declines the revised session, confirms the displayed refund and simulates uncertainty. As admin, open **Refund and notification review**, verify the demo repayment, and record the outcome with a new UUID and review note. B can return to the booking to see the final state.
8. Run the worker command and open each customer's **Notifications**. Open the corresponding booking or waitlist entry from the inbox and mark a notice as read. To rehearse a cancellation, cancel the first session and confirm that its outstanding unused admissions offer a full net refund.
9. Re-seed before repeating the full purchase demo or running the live browser suite against a previously used fixture.

## JSON APIs

All account endpoints verify the server identity. Cookie-based mutations require the application Origin and JSON. Native clients may use a valid bearer token. Private responses use `Cache-Control: private, no-store`.

| Path | Methods and actions |
| --- | --- |
| `/api/reservations/:id/payment-attempts` | POST includes `refund_policy_id` from the current reservation's `refund_policy.id`, in addition to the usual quote version and retry key. |
| `/api/reservations/:id/care` | GET refund options, schedule choice and history. POST `refund`, `accept`, `legacy_review`, or `demo`. Refund confirms `ticket_ids`, `mode`, `change_id`, `amount_minor` and `idempotency_key`. |
| `/api/host/events/:id/operations` | GET owned operational state and history. POST `policy`, `cancel`, or `reschedule`, with the selected scope and the expected schedule or policy version. |
| `/api/waitlist` | GET owner entries. Optional `entry` selects a specific owned entry. POST `join`, `accept`, or `leave`. |
| `/api/notifications` | GET inbox. POST the notice `id` to mark it read. |
| `/api/admin/post-purchase` | GET review queues. POST `refund` or `legacy` to record an authorized decision. |
| `/api/refunds/demo/callback` | POST exact JSON bytes with `provider_reference`, `refund_id`, integer `amount_minor`, `currency:"BDT"`, and `outcome` of `succeeded`, `failed` or `uncertain`. Send the hex HMAC-SHA-256 of the prefix `tixwix.refund:` followed by the exact body bytes in `x-tixwix-demo-refund-signature`. |

## Verification and changed files

| Check | Result |
| --- | --- |
| `npm run lint`, `npm run typecheck`, `npm run build` | Passed with Node 24.11.0. |
| `npm test` | 49 passed, including mocked RPC/controller tests and embedded PostgreSQL tests. |
| `npm run test:postgres` | 29 passed on disposable native PostgreSQL. Independent connections exercised refund and check-in contention, schedule decisions, numbered and GA offer expiry, and concurrent worker delivery. |
| `npm run test:e2e` | 16 passed in desktop and mobile Chromium against the production build. The new interaction check used mocked API responses. |
| `npm run test:integration` and the authenticated Sprint 3 browser test | Four integration tests and one browser test skipped. Supabase could not run locally because Docker or Podman was unavailable. |

Run `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:postgres`, `npm run build`, then `npm run test:e2e`. Run the opt-in authenticated browser test with a fresh seeded loopback stack and a build configured for the same stack:

```powershell
$env:SUPABASE_TEST_POST_PURCHASE = 'true'
$env:SUPABASE_TEST_EVENT_USERS_FILE = '.qa/reservation-demo-users.json'
npm run test:e2e:live -- post-purchase.spec.ts
```

- `supabase/migrations/20261204044758_post_purchase.sql` adds private audit and job tables, refund and scheduling transactions, queue allocation, authorization, and inventory/check-in integration.
- `src/lib/post-purchase.ts`, `src/controllers/post-purchase.ts`, `src/services/post-purchase.ts`, `src/repositories/post-purchase.ts` and App Router API handlers implement the contracts, authorization and workflow entry points. The existing checkout files capture the policy and gate downloads.
- `src/components` and `src/app` add controls to the existing account, public event, host and administrator pages.
- `scripts/post-purchase-worker.mjs` runs bounded local or scheduled delivery and waitlist batches.
- `tests/native/post-purchase.mjs` uses separate native PostgreSQL connections for refund, check-in, waitlist and worker contention. `tests/e2e-live/post-purchase.spec.ts` exercises the authenticated browser flow against isolated Supabase.
