# Deployment (Vercel)

The dashboard lives in the `sales-dashboard/` folder of the private GitHub
repository `justinzook555-ux/Justin`, next to the shipping calculator. The
two are completely separate: the shipping calculator deploys to Netlify from
the repository root (`netlify.toml` publishes only `public/`), and the
dashboard deploys to Vercel from `sales-dashboard/`. Changing one does not
change the other.

## One-time setup

1. https://vercel.com → **Add New → Project** → import
   `justinzook555-ux/Justin` (grant Vercel access to that one repository).
2. **Root Directory:** `sales-dashboard`. Framework: Next.js (detected).
   Leave build and install commands as default.
3. **Settings → Git → Ignored Build Step:** choose "Only build if there are
   changes in the root directory" (so shipping-calculator commits don't
   redeploy the dashboard).
4. **Settings → Environment Variables** (Production): add the values from
   [SETUP.md](SETUP.md). Start with nothing, or only `DATA_MODE` unset, to
   publish the demo first.
5. Deploy. Note the address Vercel gives you; that is `APP_URL` (or add a
   company subdomain under **Settings → Domains**).

## Scheduled syncs

`vercel.json` schedules three jobs (times are UTC):

| Job | Schedule | Does |
|---|---|---|
| `/api/cron/salesforce` | every 15 minutes | Salesforce + RingCentral call logs (incremental) |
| `/api/cron/quickbooks` | hourly at :07 | QuickBooks invoices, sales receipts, credits |
| `/api/cron/reconcile` | 07:30 UTC daily (2:30 or 3:30 am Eastern) | compares with Salesforce, removes purged records, writes the data-quality report |

- **A 15-minute schedule needs Vercel Pro.** The Hobby plan only allows cron
  jobs that run once a day, and Vercel refuses to deploy a project whose
  `vercel.json` asks for more. On Hobby, change all three schedules in
  `vercel.json` to once a day (administrators can still press *Sync now*
  in Settings at any time).
- Cron jobs run only on the **production** deployment. The jobs refuse to
  run unless `CRON_SECRET` is set (Vercel then sends it automatically as
  `Authorization: Bearer …`).
- Each job has a 5-minute limit. A large first sync simply continues on the
  next run; progress is saved after every page of records.

## Going live checklist

1. Supabase project, migrations, first administrator (SETUP §1–3).
2. `DATA_MODE=live`, `APP_URL`, `CRON_SECRET` set; redeploy.
3. Salesforce credentials; `npm run sf:inspect`; mapping verified (SETUP §4).
   The first sync loads from 1 January two years back. For older history:
   ```bash
   npm run sync:backfill -- --from 2024-01-01
   ```
4. Reps added on Settings → Representatives, users on Settings → Users.
5. Settings → Goals: *Load reference figures* (benchmarks from the brief,
   labelled unverified/provisional/proposed), then add approved targets.
6. Settings → Business rules: review every group with management and tick
   *confirmed*.
7. QuickBooks (SETUP §5) when ready.
8. Work through [DATA-VALIDATION.md](DATA-VALIDATION.md) before relying on
   the numbers.

## Checking it is working

- **Freshness** (top right of every page) shows the last successful sync
  for each source. Amber or red means behind schedule or failing; open
  Settings → Connections & data → Sync history for the message.
- `GET /api/cron/salesforce` without the secret must return 401.
- A blocked Salesforce run with "field mapping not verified" means step 3
  is incomplete. Nothing is imported until it is.

## Rolling back

Vercel → **Deployments** → pick the last good deployment → **Promote to
Production**. The database is unaffected by rolling back code.
