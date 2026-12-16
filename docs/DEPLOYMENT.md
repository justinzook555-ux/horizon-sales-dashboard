# Deployment (Vercel free plan + Supabase scheduler)

The dashboard is its own **public** GitHub repository,
`justinzook555-ux/horizon-sales-dashboard`. Anyone can read the code, so
secrets and real data never go in it: they live in Vercel, Supabase and
GitHub's encrypted Actions secrets. Vercel builds and hosts it:
every push to `main` updates the live dashboard about a minute later. It has
nothing to do with the shipping calculator (Netlify, separate repository).

Everything runs on free plans:

| Service | Plan | Used for |
|---|---|---|
| Vercel | Hobby (free) | Hosting, the passcode screen, the nightly sync jobs |
| Supabase | Free | Database and history, and the daytime data refresh (every 15 minutes on weekdays) |
| GitHub Actions | Free for public repositories | A backup daytime refresh (every 30 minutes, when GitHub runs it) |

Vercel describes Hobby as being for personal, non-commercial use. If Vercel
asks, or more frequent syncs are wanted, upgrading to Pro needs no code
change (the daytime schedule could then move into `vercel.json`).

## One-time setup

1. Go to https://vercel.com and **Sign Up → Continue with GitHub**, choosing
   the Hobby plan.
2. **Add New → Project**. When Vercel asks for GitHub access, give it access
   to **only** `horizon-sales-dashboard`. Click **Import** next to it.
3. Leave the framework (Next.js) and Root Directory as detected.
4. Open **Environment Variables** on the same screen and add one:
   `DATA_MODE` = `live`.
   With live mode and no database yet, the site shows only a "Setup needed"
   page, so nothing is visible to anyone before the passcodes are set.
   (Demo mode has no passcode; don't publish it, because anyone with the
   address could open it.)
5. Click **Deploy**. The address Vercel gives you (for example
   `https://horizon-sales-dashboard.vercel.app`) is the dashboard's address;
   GitHub needs it later as the `APP_URL` secret.
6. Check **Settings → Functions**: *Fluid Compute* should be on (the default
   for new projects). It allows each sync request its full 5 minutes.
7. Continue with [SETUP.md](SETUP.md). After adding or changing any
   environment variable, redeploy: **Deployments** → the top entry's **⋯**
   menu → **Redeploy**.

## Scheduled syncs

Times are UTC. 11:00–23:45 UTC is about 7 am–7 pm Eastern in summer and
6 am–6 pm in winter.

| What | When | Run by |
|---|---|---|
| Salesforce + RingCentral call logs | Every 15 minutes, Monday–Friday, 11:00–23:45 | Supabase's scheduler (`supabase/daytime-sync.sql`) |
| QuickBooks | Every 15 minutes, Monday–Friday, 11:00–23:45 | Supabase's scheduler |
| Salesforce + RingCentral call logs | Nightly, between 06:00 and 07:00 | Vercel Cron (`vercel.json`) |
| QuickBooks | Nightly, between 07:00 and 08:00 | Vercel Cron |
| Reconciliation and data-quality report | Nightly, between 08:00 and 09:00 | Vercel Cron |
| Salesforce and QuickBooks (backup) | Every 30 minutes, Monday–Friday, 11:00–23:30, when GitHub runs it | GitHub Actions (`.github/workflows/sync.yml`) |

Administrators can also press **Sync now** in Settings → Connections & data
at any time. A Salesforce round stops after about 3½ minutes; when there is
more to read, the button starts the next round by itself until the import
is caught up (leave the page open; **Stop after this round** stops it).

**Turning on the daytime refresh (once):**

1. In Supabase, open the project → **SQL Editor** → **New query**.
2. Paste the whole of `supabase/daytime-sync.sql` and press **Run**. It
   should say "Success". Running it again is harmless.
3. Check: **Integrations → Cron → Jobs** lists `dashboard-daytime-sync`.
   Within 15 minutes during weekday working hours, the dashboard's
   Settings → Connections & data shows **Daytime refresh: Last started …**
   on the Salesforce and QuickBooks boxes.

It needs no secret. Supabase only asks; the dashboard's
`/api/cron/daytime` starts a sync only during the weekday window above and
at most once per source every 10 minutes, and it never returns any data
(`src/lib/integrations/daytime.ts`). It replies straight away and the sync
carries on in the background, so Supabase never waits for it.

If the dashboard's address ever changes, edit the two addresses in
`supabase/daytime-sync.sql` and run it again. To stop the daytime refresh:
`select cron.unschedule('dashboard-daytime-sync');` in the SQL Editor.

**The backup (GitHub Actions), once, after `CRON_SECRET` is set in Vercel:**

GitHub's free scheduler runs late or skips runs when it is busy (in its
first week here it started only a couple of the runs it should have), so the
dashboard doesn't rely on it. It does no harm: if a sync is already running,
the extra request is skipped.

1. On GitHub, open the `horizon-sales-dashboard` repository → **Settings** →
   **Secrets and variables** → **Actions** → **Secrets** tab.
2. **New repository secret**: name `APP_URL`, value the dashboard address
   (no trailing slash). It is stored as a secret so it stays hidden in the
   public logs.
3. **New repository secret**: name `CRON_SECRET`, value the same one you put
   in Vercel.
4. **Actions** tab → **Sync data** → **Run workflow**. A green tick means it
   worked. A red cross means the dashboard refused or failed; the run says
   which (most often `CRON_SECRET` doesn't match Vercel's).

Until both are set, the workflow ends quietly without doing anything.
Because the repository is public, anyone can read these run logs, so they
show only whether each sync worked; details are in the dashboard under
Settings → Connections & data → Sync history.

Notes:

- The nightly jobs and the backup refuse to run unless `CRON_SECRET` is
  set; Vercel sends it to its own nightly jobs automatically, and the GitHub
  workflow sends the copy stored in GitHub.
- Each request has 5 minutes (the Hobby limit). The dashboard stops a sync
  after 4 minutes and the next run carries on where it left off (progress is
  saved after every page of records), so a large first import simply takes
  several runs.
- Pages don't wait for a sync. When a sync finishes, it saves one compressed
  copy of the dashboard's records (a few MB) in a private Supabase Storage
  bucket, `dashboard-cache`, which it creates the first time. A server that
  is starting up downloads that one file instead of reading every record
  from the database (about 170 requests). On the test copy this cut a fresh
  server's first page from 4.8 to 1.2 seconds, and from 10.4 to 1.4 seconds
  on a slower link. Each server keeps its copy in memory and, after a sync,
  shows it while swapping in the newer shared copy in the background. If
  the shared copy is missing or falls more than 20 minutes behind the
  syncs, servers read the database as before (only the rows saved since
  their last read, with a full read every 6 hours) and share what they
  read. Nothing needs setting up; the bucket uses the same secret key as
  the database. This keeps Supabase's free data-transfer allowance safe
  with syncs every 15 minutes. Calls and emails are read from 90 days before the
  call-data start date (Settings → Business rules), since no measure looks
  further back.
- Vercel may miss a nightly run now and then. The dashboard allows an hour
  of lateness before it shows **Behind schedule** (top right of every page).
- Cost: none.
- **GitHub pauses scheduled workflows in public repositories after 60 days
  with no new commits** (it emails a warning first). That only stops the
  backup. To restart: **Actions → Sync data → Enable workflow**.
- To change the schedule, change `supabase/daytime-sync.sql` (and run it
  again in Supabase), `vercel.json`, `.github/workflows/sync.yml` and
  `src/lib/integrations/schedule.ts` together.

## Going live checklist

1. Vercel project created with `DATA_MODE=live` (above).
2. Supabase project and tables (SETUP §1).
3. `TEAM_PASSCODE`, `ADMIN_PASSCODE` and `CRON_SECRET` in Vercel; redeploy
   (SETUP §2).
4. Open the dashboard with the admin passcode (SETUP §3).
5. Daytime refresh turned on in Supabase, and the backup in GitHub (above).
6. Salesforce credentials in Vercel; redeploy. **Settings → Connections &
   data → Scan Salesforce setup**; go through the field mapping with your
   Salesforce administrator and tick **Verified** (SETUP §4). The first
   sync then loads records from 1 January two years back.
7. Reps on Settings → Representatives. Give the team the team passcode.
8. Settings → Goals: **Load reference figures** (benchmarks from the brief,
   labelled unverified/provisional/proposed), then add approved targets.
9. Settings → Business rules: review every group with management and tick
   *confirmed*.
10. QuickBooks (SETUP §5) when ready.
11. Work through [DATA-VALIDATION.md](DATA-VALIDATION.md) before anyone
    relies on the numbers.

## Checking it is working

- **Freshness** (top right of every page) shows the last successful sync.
  Amber or red means behind schedule or failing; open Settings →
  Connections & data → Sync history for the message.
- On GitHub, **Actions → Sync data** lists every daytime run with a tick or
  a cross.
- Opening the dashboard address + `/api/cron/salesforce` in a browser must
  say `Unauthorized` (it needs the secret).
- A Salesforce run marked *blocked* with "field mapping not verified" means
  checklist step 6 is incomplete. Nothing is imported until it is.

## Rolling back

Vercel → **Deployments** → pick the last good deployment → **⋯** →
**Promote to Production**. The site goes back to that version immediately;
the database is not affected. Then undo the change in GitHub, because the
next push to `main` deploys whatever is there.
