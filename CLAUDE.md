# CLAUDE.md — Horizon Sales Performance Dashboard

## Who you're working with

The maintainer is **not a software engineer** and is new to git. They know
the sales team, Salesforce and the business far better than the code.

- **Explain in plain English** what you're about to do and why, in a
  sentence or two, before doing it. Define unavoidable technical words the
  first time.
- **One step at a time.** When they must do something themselves (Vercel,
  Supabase, GitHub, Salesforce), give numbered, click-by-click steps and
  wait for them to confirm before moving on.
- **You run the commands** and report the results in plain words.
- **Never ask them to paste a key, secret, password or token into chat.**
  Secrets and the two passcodes live only in Vercel → Project → Settings →
  Environment Variables,
  plus `CRON_SECRET` and `APP_URL` as GitHub → Settings → Secrets and
  variables → Actions secrets. Point them to the screen; they type the value
  there.
- If something goes wrong, say so plainly, say what it means for the live
  dashboard (usually: nothing has changed yet), and propose the fix.

## What this is

An internal, read-only web app that scores each rep on eight categories (1
point per target met, once management has verified the data) and reports seven
supporting KPIs, from Salesforce (with RingCentral call logs) and QuickBooks.
Next.js + TypeScript, Supabase (database), hosted on Vercel's
free (Hobby) plan. See `README.md` for the layout of the code and `docs/`
for setup, deployment, metric definitions and data validation.

**Pushing to `main` updates the live dashboard** (Vercel deploys it in about
a minute). Always show a plain-English summary of the change and get a clear
"yes" before pushing to `main`. Never push something whose checks fail.

## Rules that must not be broken

1. **Read-only.** Never write to Salesforce or QuickBooks, and never contact
   customers. The integrations only read.
2. **No made-up data or rules.** Never present demo or invented figures as
   real, never invent historical numbers, and never assume a Salesforce or
   QuickBooks field mapping or a business rule. Unknowns stay visible as
   unverified/unconfirmed in Settings until the maintainer or management
   decides.
3. **Missing data is never zero.** RingCentral history starts September 16,
   2026; earlier call data is "not available", not 0.
4. **Secrets stay on the server.** Never put credentials in code, in the
   browser bundle, in docs or in commits. Only `NEXT_PUBLIC_*` values may
   reach the browser.
5. **Access is by passcode, checked on the server** for every page, action
   and API route (`src/lib/auth/passcode.ts`). The team passcode
   (`TEAM_PASSCODE`) sees everything, including every rep's figures, but
   can't change settings; only the admin passcode (`ADMIN_PASSCODE`) can.
   This replaced per-person sign-in at the maintainer's request on
   December 11, 2026 ("all time access"; they chose a shared passcode
   knowing reps would then see each other's numbers). Don't reintroduce
   per-person logins or rep-only views unless they ask. Never weaken the
   passcode check or let the team passcode change settings.
   On December 16, 2026 the maintainer chose **personal passcodes** for the
   Action Center checklist: the admin creates one per salesperson in
   Settings → Representatives (stored only as a salted hash in
   `rep_passcodes`). It opens the same pages as the team passcode; it only
   lets the Action Center record who checked an item off. Still no
   accounts or passwords. The team passcode stays view-only (TV, shared
   screens) and can't check items off.
   Later that day the maintainer asked for **six-digit** personal
   passcodes. Because the sign-in screen has no name field, a guess is
   checked against every salesperson's code, so the team shares a limit of
   10 wrong tries per hour (`sign_in_guard` and `sign_in_try()`,
   `src/lib/auth/personal-sign-in.ts`). Don't remove or loosen that limit,
   and keep personal passcodes closed when the counter can't be reached.
   On December 17, 2026 the maintainer asked for a **TV link**: a secure,
   read-only way to show the TV scoreboard. The admin makes it in
   Settings → Representatives → TV display. Its key is signed with
   ADMIN_PASSCODE and carries a version stored in `integration_settings`
   (`tv.link`); the `hz_tv` cookie it sets opens `/tv` and `/api/tv/*`
   only (`src/lib/auth/tv-link.ts`, `src/proxy.ts`). Never let it open any
   other page, customer records or settings, and never put customer
   details in the TV update (`tv.scoreboard`).
   Also on December 17, 2026, to make pages load faster, a sync that ran
   calls **`/warm`** so the server that shows pages loads the records
   before anyone opens one (`src/lib/services/warm.ts`). The proxy lets
   `/warm` through, but the page answers only a request whose
   `x-horizon-warm` header carries a key made from ADMIN_PASSCODE
   (`src/lib/auth/warm-key.ts`); anything else gets "not found". It
   returns one status line and nothing else. Never let it return records,
   set a cookie or open any other page.
6. **Don't publish demo mode.** It has no passcode. The live site must run
   with `DATA_MODE=live`.
7. **Excluded people** (Mark Zook, Nicole Bucala) never appear anywhere.
8. **This repository is public** (the maintainer's choice): anyone can read
   the code, the docs, the commit history and the GitHub Actions logs.
   Never commit secrets, `.env` files, real Salesforce/QuickBooks data, CSV
   exports, the Salesforce setup report, customer details, or anything
   about individual reps beyond what is already here. Workflow steps must
   not print data, addresses or error details; they print pass/fail only.
   Don't paste real data into issues or pull requests either.

## The routine for every change

1. **Start from the latest version:** `git status`, then `git pull`. If
   there are leftover uncommitted changes, ask whether they're intentional.
2. **Make the change.** Metric definitions are in `docs/METRICS.md`; keep
   it accurate when a calculation changes. Schedules live in four places
   that must agree: `vercel.json`, `supabase/daytime-sync.sql`,
   `.github/workflows/sync.yml` (a backup) and
   `src/lib/integrations/schedule.ts`.
3. **Check the work** (needs Node.js 20.9 or newer; the maintainer's Mac
   doesn't have it, so run these in a cloud session, or ask before
   installing anything):
   ```bash
   npm ci
   ```
   ```bash
   npm run typecheck
   ```
   ```bash
   npm test
   ```
   ```bash
   npm run build
   ```
   All must pass. Never "fix" a failing test by changing what it expects
   unless the change was meant to alter that result, and say so.
4. **Get the maintainer's OK:** plain-English summary, before/after example
   where numbers change, and the list of files changed. Ask: *"Ready to
   publish this to the live dashboard?"*
5. **Commit and push** with a message a non-engineer can read later, e.g.
   `Count in-person visits as follow-up`.
6. **Verify:** check the deployment finished (Vercel → Deployments shows
   **Ready**, or the commit's status on GitHub), then that the live site
   still refuses unauthenticated sync requests:
   ```bash
   curl -s -o /dev/null -w "%{http_code}\n" https://horizon-sales-dashboard.vercel.app/api/cron/salesforce
   ```
   Expect `401`. Ask the maintainer to open the dashboard and confirm the
   page you changed looks right.

## If something broke on the live dashboard

- **Fastest fix:** Vercel → Deployments → last good deployment → **⋯** →
  **Promote to Production**. Then fix it in git, because the next push to
  `main` deploys whatever is there.
- **Undo in git:** `git revert HEAD`, push, and Vercel redeploys the previous
  behaviour. Tell the maintainer what you're undoing first.
- **Data looks wrong or old:** Settings → Connections & data → Sync history
  shows each run's message; GitHub → Actions → Sync data shows the daytime
  runs. GitHub pauses scheduled workflows in public repositories after 60
  days with no commits: if the daytime runs stopped, Actions → Sync data →
  **Enable workflow**.

## Glossary (for explaining to the maintainer)

- **Repository (repo):** the project's folder plus its full history, kept on
  GitHub.
- **Commit:** a saved snapshot with a short note. You can always go back.
- **Push / pull:** send commits up to GitHub / bring newer ones down.
- **`main`:** the main line of history. Whatever is on `main` is live.
- **Deploy:** Vercel taking the latest version from GitHub and putting it on
  the website. Happens automatically after each push to `main`.
- **Environment variable:** a setting stored in Vercel (like a key) that the
  site reads but that isn't in the code.
- **Sync:** the dashboard copying new and changed records from Salesforce or
  QuickBooks into its own database. It never changes the originals.
- **Supabase scheduler (pg_cron):** a clock built into the database; here it
  asks the dashboard to sync every 15 minutes during the working day.
- **GitHub Actions:** GitHub's free scheduler; a backup that also asks for a
  sync every 30 minutes, though GitHub often runs it late or skips it.
