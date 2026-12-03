# Sprint 2, Division 2 · checkout and admission

This division takes a seat or general-admission reservation through optional promo pricing, verified demo payment, confirmed booking, ticket download, and one-time check-in.

| Requirement | Implementation |
| --- | --- |
| F8 | Checkout shows held items, BDT subtotal, discount, total, original hold deadline, and payment or reconciliation status. Paid inventory remains allocated after the deadline. |
| F9 | The opt-in simulator produces signed success and failure events. It verifies callback authenticity, references, amount and currency, records failures and reconciliation, and confirms purchases atomically. Real payment gateway integration remains outstanding. |
| F10 | Approved event owners and administrators manage fixed-BDT and whole-percentage campaigns. Each campaign belongs to an eligible event and can set dates, a subtotal minimum, a total cap, and a per-customer cap. |
| F11 | Each paid admission gets a distinct QR and manual code. The buyer can view tickets from checkout and My account, and download each as a self-contained, printable HTML file. |
| F12 | Approved owners and administrators select a session and verify an admission by camera or manual entry. A successful check-in records the session, time, ticket, and operator. |

## Migration and transaction rules

Apply `20261203110620_checkout_admission.sql` after `20261117164313_session_reservations.sql`. The migration adds checkout fields, campaigns, redemption claims, payment attempts and receipts, tickets, and check-in records. The original booking and item prices remain intact. Apply these migrations to an isolated database for the demo. Review migration history before applying any change to a shared project.

Reservation, inventory, payment and campaign writes take the same parent event lock. A payment attempt reserves its promo claim while its booking and deadline are valid. Checkout revalidates campaign rules and the displayed quote version before starting a new attempt. A verified result uses the attempt’s stored quote and reserved claim, including after a campaign edit. A failure or normal release frees the claim. Deadline checks use the database clock, so a claim stops counting at expiry even before a session request updates the row. Percentage discounts round down to the minor unit, and a discount can cover the full subtotal.

Verified callbacks first serialize on the provider event reference, then on the event row. A matching replay returns the original receipt. Reusing the provider reference with a different payload returns a conflict. A successful callback checks publication, session start, booking state, and deadlines before writing the successful attempt, booking history, promo redemption, receipt, and all admissions in one transaction. A successful result after expiry, release, session unavailability, or payment confirmation is recorded for reconciliation. Signed amount and currency mismatches are also recorded for review. Checkout shows the latest reconciliation reference, and administrators can view the full queue at `/admin/payments`.

The booking keeps its paid allocation and snapshots its event title, venue, session time, and ticket labels. Each ticket credential contains random data only. Check-in acquires the ticket row and inserts an entry under a unique ticket key. The operator can admit a ticket for the selected session even if the show is scheduled for a future date, which also supports rehearsals with the seeded event.

## Local setup

Use Node **22.23.4** from `.nvmrc` or supported Node **24 LTS**. Start Docker, then run these commands from a fresh checkout.

```powershell
npm ci
supabase start
supabase migration up --local
if (-not (Test-Path .env.local)) { Copy-Item .env.example .env.local }
```

Use `supabase status` to find the local API URL, publishable or anon key, privileged key, and database connection string. Set these values in the ignored `.env.local` for the isolated demo.

```dotenv
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=<local publishable or anon key>
APP_URL=http://127.0.0.1:3000
TIXWIX_DEMO_PAYMENTS=true
TIXWIX_DEMO_PAYMENT_SECRET=<at least 32 random bytes encoded as text>
TIXWIX_PAYMENT_SERVICE_KEY=<local secret or service-role key>
```

Generate a signing secret with `node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"`. The two payment keys are server-only values. Enable the flag only on local or isolated demo deployments. Payment attempts, simulator actions, and callbacks require the flag, signing secret and privileged key. Leave the flag disabled on ordinary deployments.

Set the following in your shell for the existing reservation seed. It requires loopback API and database URLs and creates a distinct fixture on each run.

```powershell
$env:SUPABASE_TEST_URL = 'http://127.0.0.1:54321'
$env:SUPABASE_TEST_PUBLISHABLE_KEY = '<local publishable or anon key>'
$env:SUPABASE_TEST_SERVICE_ROLE_KEY = '<local secret or service-role key>'
$env:SUPABASE_TEST_DB_URL = 'postgresql://postgres:LOCAL_PASSWORD@127.0.0.1:54322/postgres'
node scripts/seed-reservation-demo.mjs
npm run dev
```

The event slug is in ignored `.qa/reservation-demo.json`. The admin, approved host, and two customer logins are in ignored `.qa/reservation-demo-users.json`. Use separate browser profiles for each account. Open the app at `http://127.0.0.1:3000`.

## Faculty demo

1. As the host, open the seeded event from **My Events** and choose **Promo campaigns**. Create an enabled code such as `DEMO50` with a fixed BDT 50 discount, a campaign covering today, total limit 2 and per-customer limit 1.
2. As the customer, open the event’s public page. Choose the first session and three general-admission tickets, then continue to checkout. Apply `DEMO50` to show BDT 750 subtotal, BDT 50 discount, and BDT 700 total.
3. Start a demo payment and simulate failure. Retry before the deadline and simulate success. Refresh the page to confirm the price and ticket links persist.
4. Open **View and download tickets**. Download the three HTML files, then open one offline to show its QR code, manual code, venue and Dhaka session time. **My account → My tickets** also opens the confirmed booking.
5. As the host, open **Ticket check-in**, select the event and the other session, and enter a downloaded code to show the wrong-session result. Select the purchased session and admit it. Repeat the same code to show the already-checked-in outcome. Scan another ticket by camera on localhost or HTTPS if the browser grants access.

For a rehearsal of the earlier two-customer hold and release flow, use an unpurchased numbered seat. Re-seed before repeating the full payment test so there is room for another three-admission purchase.

## JSON API

Private JSON responses use `Cache-Control: private, no-store`. Cookie-based mutations require JSON and the application Origin. A native client can send `Authorization: Bearer <Supabase access token>`. Owner and operator identity come from the verified session and protected database roles.

| Method and path | Request and response |
| --- | --- |
| GET `/api/reservations/:id` | Owner receives `{reservation}` with `state`, `checkout_open`, `server_now`, `expires_at`, `items`, `currency`, integer `subtotal_minor`, `discount_minor`, `total_minor`, `promo_code`, `quote_version`, latest `payment` and latest `reconciliation`. |
| POST `/api/reservations/:id/release` | Send `{}`. Returns the current reservation. A confirmed booking stays confirmed. |
| POST `/api/reservations/:id/promo` | Send `{code}` or `{code:null}` to remove it. Returns `{reservation}`. Use the updated quote version for payment. |
| GET/POST `/api/manage/events/:id/promos` | Event owner or admin. GET returns `{campaigns}`. POST sends `{id,version,campaign}`, with null ID and version for creation. `campaign` includes `code,kind,value,starts_at,ends_at,minimum_subtotal_minor,usage_limit,per_customer_limit,enabled`. Use offset-aware timestamps, nullable caps, and `kind` of `fixed` or `percent`. Fixed `value` is in BDT minor units. Percentage `value` is a whole percent. |
| POST `/api/reservations/:id/payment-attempts` | Send `{idempotency_key,quote_version}`. Returns `{attempt}` with its own ID, stored pricing breakdown, state, provider and expiry. Reuse the UUID key and quote version to recover the same attempt after a lost response. Use a new UUID for an intentional retry after failure. |
| POST `/api/reservations/:id/payment-attempts/:attemptId/demo` | Owner sends `{outcome:"succeeded"}` or `{outcome:"failed"}` for a pending eligible attempt. Returns `{receipt,redirect}`. Follow the relative checkout path and read the stored result. |
| POST `/api/payments/demo/callback` | Server callback. Send exact JSON bytes with `provider_event_id`, `attempt_id`, `booking_id`, integer `amount_minor`, uppercase `currency`, and `outcome`. Supply a hex HMAC-SHA-256 of those bytes in `x-tixwix-demo-signature`. Returns `{receipt}` with reference, receipt time, result (confirmed, failed, ignored, reconciliation) and optional reason. |
| GET `/api/admin/payments/reconciliation?page=1` | Administrators receive `{entries,page,has_more}` with booking and attempt references, result reason, and expected and observed totals. |
| GET `/api/tickets?page=1` | Customer receives `{bookings,page,has_more}` for owned confirmed bookings. |
| GET `/api/reservations/:id/tickets` | Owner receives `{tickets}` containing ticket IDs, credentials, seat or admission label, session and check-in time. An unpaid reservation returns an empty array. |
| GET `/api/tickets/:id/download` | Owner receives a private HTML attachment containing the printable QR ticket. |
| GET `/api/admission/events` | Approved owner or admin receives `{events}` with manageable event and session IDs and names or times. |
| POST `/api/admission/check-in` | Send `{event_id,session_id,code}`. Returns `{result:{status}}` with `accepted`, `already_checked_in`, `wrong_session`, or `invalid`. Accepted or repeated scans include `checked_in_at`. Spaces, hyphens and letter case are allowed for manual entry. |

HTTP 401 covers sign-in or callback signature errors. HTTP 403 covers permission denial, 404 covers unavailable resources, 409 covers conflicts and stale quotes, and 422 covers validation or promo ineligibility. Verified reconciliation receipts return HTTP 200 so a provider can acknowledge delivery. Use the receipt result to tell reconciliation apart from confirmation.

## Verification

Run the repository checks in this order for UI changes.

```powershell
npm run lint
npm run typecheck
npm test
npm run test:postgres
npm run build
npm run test:e2e -- --workers=1 --timeout=90000
```

Results recorded on 3 December 2026 using Node 22.23.4.

| Check | Result |
| --- | --- |
| `npm ci`, lint, typecheck, and production build | Passed. |
| `npm test` | 47 passed. Includes mocked callback and download tests plus embedded PostgreSQL regressions. |
| `npm run test:postgres` | 22 passed on fresh native PostgreSQL, with scaffolded Auth and Storage. Separate connections exercised the last promo claim, competing callbacks, inventory reclamation, and competing check-ins. The suite also verified rollback after a ticket insert failure and paid inventory after expiry. |
| `npm run test:e2e -- --workers=1 --timeout=90000` | 14 passed in desktop and mobile Chromium. Includes private route protection and the check-in UI with a mocked admission API, controlled QR frames, and camera denial. |
| `npm run test:integration` | Four Supabase integration tests skipped. No isolated Supabase service or test credentials were available. |
| `npm run test:e2e:live -- reservations.spec.ts checkout.spec.ts` | Both live tests skipped. The local Supabase CLI could not start the stack because the Windows Docker engine pipe was unavailable. |

The checkout migration and test data were applied only to isolated PostgreSQL test databases. The Supabase config drops the unsupported `auth.email.enabled` entry, which the installed CLI rejected before contacting Docker. The local email confirmation setting still comes from `enable_confirmations`.

For real Supabase browser verification, seed the local stack, stop the dev server, install Chromium with `npx playwright install chromium`, and build with the local values above. Then run the existing two-customer reservation test and the new checkout test.

```powershell
$env:SUPABASE_TEST_RESERVATIONS = 'true'
$env:SUPABASE_TEST_PAYMENTS = 'true'
$env:SUPABASE_TEST_EVENT_USERS_FILE = '.qa/reservation-demo-users.json'
npm run build
npm run test:e2e:live -- reservations.spec.ts checkout.spec.ts
```

The new live test covers checkout refresh, a failed payment followed by a successful retry, three separate QR files, owner-only access, manual admission, repeated admission, and a scan from a controlled browser camera frame. It uses dedicated customer and host accounts. The previous live test covers two customers observing the same seat through hold, release, and reclamation.
