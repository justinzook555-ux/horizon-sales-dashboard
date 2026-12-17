# Horizon Sales Performance Dashboard

An internal, read-only web app for Horizon Structures management and sales
representatives. Its scorecard gives each rep 1 point for every one of eight
categories where they meet their target (see `src/lib/config/scorecard.ts`);
categories count only once management has verified their data. One of them,
Action items done (target 85%), is the share of Action Center items
completed (docs/METRICS.md, section 4a). Reports also carry supporting
figures:

1. Quote win rate (by quote cohort, count and dollars)
2. Speed to first contact on new leads
3. Follow-up compliance after a quote (day 2, around day 7, around day 14;
   one window with a follow-up is enough to pass)
4. Talk after quote: a real conversation (a call over 60 seconds or an
   email reply) within 14 days of a quote (no longer scored since
   17 December 2026)
5. Talk before quote (a real conversation before the first quote)
6. Dollars sold and average deal size
7. Calls and talk time (RingCentral logs, available from September 16, 2026)

Data comes from Salesforce (leads, opportunities, quotes, and the RingCentral
call logs that RingCentral writes into Salesforce as Tasks; a call logged
with no record attached is matched to the customer by phone number) and
QuickBooks Online (official sales). The dashboard **never** changes Salesforce or
QuickBooks records and never contacts customers.

## Where things stand

| Phase | Status |
|---|---|
| 1. Dashboards, metrics, goals, rules, exports, roles, on labelled demo data | Done. Runs today with no credentials. |
| 2. Supabase database, passcode access, history | Built. Needs a Supabase project and the two passcodes (docs/SETUP.md). |
| 3. Salesforce + RingCentral sync | Built. Blocked until an administrator verifies the field mapping against Horizon's real Salesforce. |
| 4. QuickBooks sync | Built. Needs the Intuit app, connection and the rep/deal mapping verified with the bookkeeper. |
| 5. Benchmark reconciliation | Plan in docs/DATA-VALIDATION.md; needs real data. |

Without `DATA_MODE=live`, every page shows **demonstration data** with a
banner saying so. Demo numbers are generated, not Horizon's history.

## Documents

- [docs/SETUP.md](docs/SETUP.md): every credential, exactly where to get it, and how to enter it safely.
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): putting it on Vercel's free plan, scheduled syncs (Vercel nightly + Supabase's scheduler in the daytime), going live.
- [docs/METRICS.md](docs/METRICS.md): precise definition of every number on the dashboard.
- [docs/DATA-VALIDATION.md](docs/DATA-VALIDATION.md): checking real data, reconciling the David and Denise benchmarks, open business questions.

## Running it on a computer (developers)

```bash
npm install
```
```bash
npm run dev
```

Then open http://localhost:3000. With no `.env.local`, it runs in demo mode;
use "Preview as" at the top to see each role (administrator, management,
sales rep). The live site has no individual logins: the team passcode
opens the management view and the admin passcode the administrator view.

```bash
npm test
```
```bash
npm run typecheck
```

## How it is built

| Folder | What it holds |
|---|---|
| `src/app` | Pages (Next.js App Router) and API routes (export, cron jobs, QuickBooks connection, the passcode page). |
| `src/lib/metrics` | The metric engine: pure functions, one file per KPI, fully unit-tested. |
| `src/lib/services` | What each page needs, with permissions checked on the server. |
| `src/lib/data` | Storage: `demo/` (generated, in memory) and `supabase/` (live). Pages never query a database directly. |
| `src/lib/integrations` | Salesforce, QuickBooks, reconciliation, field mappings, token encryption. |
| `src/lib/config` | Business rules (configurable), roster, measures, reference benchmarks from the brief. |
| `supabase/migrations` | Database tables, row-level security, seed values. |
| `supabase/daytime-sync.sql` | One-time setup of the daytime data refresh (Supabase's scheduler). |
| `scripts` | Optional developer tools: `sf:inspect` (same report as Settings → Scan Salesforce setup), `sync:backfill` (history older than the default two years). None is needed to go live. |
| `.github/workflows` | A backup daytime data refresh (GitHub Actions). |
| `tests` | Vitest tests: metrics, missing data, duplicates, date ranges, business hours, permissions, excluded reps, integrations. |

Security in brief: this repository is public, so it holds no secrets or
real data. Secrets exist only as server environment variables (and GitHub
Actions secrets); the browser never receives them. The live site opens
with a team passcode or a separate admin passcode (see docs/SETUP.md §2);
every page and API checks that access level on the server, and only the
admin passcode can change settings. The database refuses anyone using
Supabase's public key directly (row-level security); the dashboard reads
it with the server key. QuickBooks tokens are encrypted (AES-256-GCM) before
they are stored. Scheduled jobs require the `CRON_SECRET`.
