# TixWix

**CSE470 · Sprint 1 Divisions 1–2, Sprint 2 Divisions 1–2, and Sprint 3 Division 1**

TixWix supports **approved host → event draft → correction → resubmission → administrator publication → public discovery**, building on Division 1 registration, roles, host verification and dashboards.

The Sprint 1 migrations were applied to development Supabase project `euuastddghdsyodcnfhp`. The Sprint 2 handoffs describe verification against isolated databases. Review and apply the Sprint 2 migrations to an isolated demo stack to exercise the reservation and payment workflows. Vercel preview deployment remains pending.

## Features and scope

- Host workspace with My Events, incomplete drafts, editing, private poster uploads and separate submission.
- Event description/category, venue/address/city, Dhaka session times, BDT ticket price and capacity.
- Admin review queue, required correction feedback, resubmission, approval/publication and review history.
- Pending events are read-only. Saving published edits withdraws them atomically; stale/concurrent decisions return 409.
- Public homepage catalogue, title/category/city/date filters, URL persistence, bounded pagination, starting prices and refreshable details.
- Server identity checks, protected database roles, RLS, restricted grants, transactional writes and immutable private Storage objects.
- Session-specific seat and general-admission holds, event-scoped promo campaigns, signed demo payment results, and per-admission QR tickets with one-time check-in.
- Customer cancellations and refunds, operational session changes, timed waitlist offers, and an in-app inbox. See the [Sprint 3 handoff](docs/sprint-3-division-1.md) for demo and worker setup.
- JSON APIs shared by the website and a future Flutter client.

**F1 and the Division 2 F17 event moderation workflow are implemented. F5 remains partial** because price and availability filters and full sorting remain. Separate venue, session, and ticket records provide the **F2–F4 foundations**. The first editor handles one session and ticket category. Sprint 2 Division 2 implements F8 and F10–F12, with signed demo payments for F9. A real gateway remains outstanding under F9. See the [checkout and admission handoff](docs/sprint-2-division-2.md) for setup, verification, and a faculty demo.

## Architecture

Next.js 16 App Router, Node.js Route Handlers, TypeScript, React 19, Tailwind CSS 4, shadcn/ui and Supabase PostgreSQL/Auth/Storage.

| Layer              | Location                                  |
| ------------------ | ----------------------------------------- |
| Views              | `src/app`, `src/components`               |
| Controllers        | `src/controllers`                         |
| Business workflows | `src/services`                            |
| Persistence        | `src/repositories`, `supabase/migrations` |

Authorization uses verified caller identity and protected database roles. Most application requests use the publishable key and caller identity. The opt-in demo callback uses a server-only Supabase key after verifying the signature. Public output excludes organizer contacts and moderation notes.

## Run locally

Use Node **22.23.4** from `.nvmrc` or supported Node **24 LTS**.

```powershell
npm ci
if (-not (Test-Path .env.local)) { Copy-Item .env.example .env.local }
npm run dev
```

The ignored local configuration needs:

```dotenv
NEXT_PUBLIC_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=YOUR_PUBLISHABLE_KEY
APP_URL=http://127.0.0.1:3000
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). Configure the application for a local or isolated Supabase project. Use `supabase migration up --local` after starting the local stack. This applies the reservation and checkout migrations in order. See [setup](docs/setup.md) for Auth and administrator bootstrap and the [Sprint 2 Division 2 handoff](docs/sprint-2-division-2.md) for the seed, demo payment settings, and browser checks.

If Node is missing from PATH in this Windows workspace, the verification runtime is in ignored `.qa/node-v24.11.0-win-x64`:

```powershell
$env:PATH = (Resolve-Path '.qa/node-v24.11.0-win-x64').Path + ';' + $env:PATH
npm run dev
```

## Verification

```powershell
npm run lint
npm run typecheck
npm test
npm run test:postgres
npm run build
npx playwright install chromium
npm run test:e2e -- --workers=2
```

The [Division 2 report](docs/sprint-1-division-2.md) records actual results and opt-in hosted integration/browser commands. Mocked identity and embedded PostgreSQL tests are distinguished from real Supabase tests; skipped suites are not passes. Run a production build before browser checks and free port 3000 first. Reports, credentials and local configuration remain ignored.

## Faculty demonstration

Use separate approved-host and admin browser profiles, plus an incognito visitor.

1. At `/host`, create **Dhaka Unplugged**. Save only the title, leave, and reopen to show draft persistence.
2. Complete a Concert event in Dhaka with a future Dhaka schedule, poster, **BDT 500 General Admission** ticket and positive capacity. Save, then submit separately.
3. At `/admin/events`, request an entrance clarification with feedback.
4. As host, show the feedback, correct the address, save, and resubmit.
5. As admin, approve and publish. As visitor, combine title/category/location/date filters at `/events`, open the result, show the price, and refresh its URL.
6. Open the host editor to show publication is unchanged; save an edit and demonstrate disappearance from search and the unavailable screen at the old public URL.

Full instructions: [Division 2 handoff](docs/sprint-1-division-2.md).

## Documentation

| Document                                           | Purpose                                                        |
| -------------------------------------------------- | -------------------------------------------------------------- |
| [Sprint 2 Division 2](docs/sprint-2-division-2.md) | Demo payments, promos, tickets, check-in, and API contracts      |
| [Sprint 2 Division 1](docs/sprint-2-division-1.md) | Seating, preview, and reservation handoff                       |
| [Division 2 progress](docs/sprint-1-division-2.md) | Scope, migrations, verification and faculty demo               |
| [Event JSON API](docs/division-2-api.md)           | Endpoints, payloads, errors, permissions and publication rules |
| [Division 1 handoff](docs/sprint-1-division-1.md)  | Historical account and host-verification record                |
| [Account/host API](docs/api.md)                    | Existing Division 1 contract                                   |
| [Setup](docs/setup.md)                             | Auth, bootstrap and future Vercel connection                   |
| [Architecture](docs/architecture.md)               | Original MVC mapping                                           |
| [Assets](docs/assets.md)                           | Imagery and font provenance                                    |

The image in `docs/images/homepage.png` is the historical Division 1 interface, not the current catalogue. The interface continues to evolve.

**Maintainer:** [Rifat Sadeq Priyo](https://github.com/rifatpriyo) · **Course:** CSE470

## Sprint 2 Division 1

### Session contributions — 19 November 2026

Implemented by [mercyous14](https://github.com/mercyous14), extending the team's existing event creation, moderation and discovery workflows:

- Session-specific numbered seats and general-admission inventory, with host controls for assigning a small concert-hall layout.
- Keyboard-accessible seat selection and an on-demand Three.js audience-view preview, including different front/rear viewpoints and a fallback when 3D is unavailable.
- Atomic 10-minute reservations with pending checkout, stored BDT price breakdowns, retry protection, refresh recovery, cancellation and database-clock expiry.
- Availability updates, owner-only reservation access, and safeguards against host edits that would invalidate allocated inventory.
- JSON APIs for future Flutter/payment integration, an additive migration, reproducible local demo data, and database/browser verification.

**Verification:** lint, TypeScript and the production build passed; 42 unit/embedded-database tests, 13 native PostgreSQL checks, 12 desktop/mobile browser tests and 2 preview checks passed. The successful browser run used `npm run test:e2e -- --workers=1 --timeout=90000`. Four real Supabase integration tests and the authenticated two-customer browser test were skipped because local services and credentials were unavailable; those are not passes.

**Migration:** `supabase/migrations/20261117164313_session_reservations.sql`. Apply it only after reviewing the target database's existing migration history. This session did not modify the shared Supabase database.

Read the [reservation handoff](docs/sprint-2-division-1.md) for the Division 1 two-browser demo, API contracts, and Windows test-path workaround. F6/F7 are implemented with the verification limits above. The [Division 2 handoff](docs/sprint-2-division-2.md) covers payment confirmation, digital tickets, and QR check-in.
