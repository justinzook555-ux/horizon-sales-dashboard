# Deployment (Vercel free plan + GitHub Actions)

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
| GitHub Actions | Free for public repositories | The daytime data refresh (every 30 minutes on weekdays) |
| Supabase | Free | Database and history |

Vercel describes Hobby as being for personal, non-commercial use. If Vercel
asks, or more frequent syncs are wanted, upgrading to Pro needs no code
change (the daytime schedule can then move into `vercel.json`).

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

Times are UTC. 11:00–23:30 UTC is about 7 am–7 pm Eastern in summer and
6 am–6 pm in winter.

| What | When | Run by |
|---|---|---|
| Salesforce + RingCentral call logs | Every 30 minutes, Monday–Friday, 11:00–23:30 | GitHub Actions (`.github/workflows/sync.yml`) |
| QuickBooks | Every 30 minutes, Monday–Friday, 11:00–23:30 | GitHub Actions |
| Salesforce + RingCentral call logs | Nightly, between 06:00 and 07:00 | Vercel Cron (`vercel.json`) |
| QuickBooks | Nightly, between 07:00 and 08:00 | Vercel Cron |
| Reconciliation and data-quality report | Nightly, between 08:00 and 09:00 | Vercel Cron |

Administrators can also press **Sync now** in Settings → Connections & data
at any time.

**Turning on the daytime refresh (once, after `CRON_SECRET` is set in
Vercel):**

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

- The jobs refuse to run unless `CRON_SECRET` is set; Vercel sends it to its
  own nightly jobs automatically, and the GitHub workflow sends the copy
  stored in GitHub.
- Each request has 5 minutes (the Hobby limit). The dashboard stops a sync
  after 4 minutes and the next run carries on where it left off (progress is
  saved after every page of records), so a large first import simply takes
  several runs. Pressing **Sync now** a few times speeds it up.
- GitHub can start scheduled runs late when it is busy, and Vercel may miss
  a nightly run now and then. The dashboard allows an hour of lateness
  before it shows **Behind schedule** (top right of every page).
- Cost: none. GitHub Actions is free for public repositories.
- **GitHub pauses scheduled workflows in public repositories after 60 days
  with no new commits** (it emails a warning first). The dashboard then
  shows *Behind schedule* during the day. To restart: **Actions → Sync data
  → Enable workflow**.
- To change the schedule, change `.github/workflows/sync.yml`, `vercel.json`
  and `src/lib/integrations/schedule.ts` together.

## Going live checklist

1. Vercel project created with `DATA_MODE=live` (above).
2. Supabase project and tables (SETUP §1).
3. `TEAM_PASSCODE`, `ADMIN_PASSCODE` and `CRON_SECRET` in Vercel; redeploy
   (SETUP §2).
4. Open the dashboard with the admin passcode (SETUP §3).
5. Daytime refresh turned on in GitHub (above).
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
