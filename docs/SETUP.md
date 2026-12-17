# Setup: credentials and where to get them

**Rule one:** credentials and passcodes are typed only into Vercel's
*Environment Variables* screen (plus `CRON_SECRET` and `APP_URL` as GitHub
*Actions secrets*, see Deployment). The code repository is public, so a
secret typed anywhere else in it would be visible to anyone. Never paste a
key, secret, passcode or password into chat, email, a ticket, a spreadsheet,
or any file that is committed. If one leaks, change it (instructions per
service below).

`.env.example` lists every setting by name. Settings → Connections & data
shows which ones are set, but never their values.

The order below is the order to do things in. Menu names change from time
to time at each provider; if a label differs slightly, look for the closest
match.

---

## 1. Supabase (the dashboard's database)

**What you get:** `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (or
`SUPABASE_SECRET_KEY`). The dashboard also accepts
`NEXT_PUBLIC_SUPABASE_URL`. It doesn't use Supabase's public (anon or
publishable) key, or Supabase's own sign-in.

1. **Create and connect the database (easiest through Vercel):** in the
   Vercel project, **Storage → Create Database → Supabase**, Free plan, an
   eastern US region, then connect it to the project with all environments.
   Vercel fills in the settings above by itself, so no key is copied by
   hand. Any "public prefix" it asks for doesn't matter: the dashboard only
   talks to Supabase from the server. Then click **Open in Supabase** for
   the next step.
   *(Alternative: create a project at https://supabase.com and copy the
   Project URL and the service_role/secret key from Project Settings → API
   Keys into Vercel's Environment Variables under the names above.)*
2. Create the tables: open **SQL Editor**, and run each file in
   `supabase/migrations/` **in order** (open the file on GitHub, use **Copy
   raw file**, paste it into a new query, click **Run**; each should say
   *Success. No rows returned*):
   1. `20261211000001_core_schema.sql`
   2. `20261211000002_row_level_security.sql`
   3. `20261211000003_seed_reference.sql`
   4. `20261215000001_three_d_builder.sql`
   5. `20261216000001_phone_matching.sql`
   6. `20261217000001_action_checklist.sql` (the Action Center checklist
      and personal passcodes)
   7. `20261217000002_sign_in_guard.sql` (the limit on wrong
      personal-passcode tries)

   If Supabase warns about a "potential issue" or Row Level Security on the
   first file, run it anyway: the second file turns those protections on.
   Running a file twice by mistake is harmless (it reports "already exists"
   and changes nothing).

*Rotating:* Project Settings → API → regenerate the key, then update it in
Vercel and redeploy.

---

## 2. Passcodes and the cron secret

All of these go in Vercel → Project → **Settings → Environment Variables**
(Production). Redeploy afterwards (Deployments → ⋯ → Redeploy).

- `TEAM_PASSCODE`: the passcode the sales team types to open the
  dashboard. Everyone with it sees every page and every rep's figures, and
  can download reports, but can't change settings. At least 8 characters;
  three or four unrelated words are easy to share and hard to guess.
- `ADMIN_PASSCODE`: a **different** passcode for the administrator. It
  opens everything the team passcode does, plus changing goals, rules and
  the roster, connecting QuickBooks and running syncs. Keep it to yourself.

  Each device asks once and then remembers (for 400 days after the last
  visit). **Sign out** at the bottom of the menu forgets it on that device.
  To cut someone off, change the passcode in Vercel and redeploy: every
  device that used it has to enter the new one. The change log shows
  "Administrator" for admin changes, since there are no personal logins.
- **Personal passcodes** (no setting in Vercel): so the Action Center
  knows which salesperson checked an item off, the administrator creates
  one passcode per salesperson in **Settings → Representatives → Personal
  passcodes**. It is a random six-digit number, shown once, on that
  screen; give it to the salesperson in person. Because six digits are
  easy to guess, the whole team gets 10 wrong tries per hour; after that,
  personal passcodes pause until the hour is up (the team and admin
  passcodes still work). They type it instead of the team passcode, once
  per device. It opens exactly what the team passcode opens; the only
  difference is that their Action Center checklist works. **Reset** signs
  out every device that used the old one; **Turn off** removes it.
  Changing `ADMIN_PASSCODE` also signs every salesperson out (they type
  their own passcode again; it doesn't change). The team passcode stays
  view-only in the Action Center, for the TV and shared screens.
- `CRON_SECRET`: a long random value that the scheduled sync jobs must
  present; anyone without it is refused. Make one on a Mac: open
  **Terminal** (Applications → Utilities), type the command below, press
  Return, and copy the line it prints:
  ```bash
  openssl rand -base64 32
  ```
  Paste it into Vercel as `CRON_SECRET`, and the same value into GitHub as
  the `CRON_SECRET` Actions secret (Deployment → "Turning on the daytime
  refresh"). Don't save it anywhere else.
- `ANTHROPIC_API_KEY` (optional, paid; not used today): the Action Center
  already shows what each customer's last email said, free, in the
  writer's own words. With this key, Claude (Anthropic) rewrites it as one
  sentence instead, at roughly 1–2 cents per email, and the email's newest
  message is sent to Anthropic. Make one at https://console.anthropic.com
  → **API Keys** → **Create Key** (billing must be set up), and paste it
  only into Vercel.
- `DATA_MODE`: `live` (set when the Vercel project is created). Without it
  the site shows labelled demo data with no passcode, which must not be
  published.

The dashboard's web address (`https://horizon-sales-dashboard.vercel.app`,
or a company subdomain later) is needed only as GitHub's `APP_URL` secret
for the daytime refresh; Vercel doesn't need it.

---

## 3. Check it opens

Open the dashboard's address. It should ask for the team passcode. Enter
the **admin** passcode on your own computer: the menu should say *Admin
passcode* at the bottom, and Settings should show *Connections & data* and
*Change log*. Everything reads "No data" until Salesforce is connected.

If it says **Setup needed**, the message names what's missing.

---

## 4. Salesforce (and RingCentral)

**What you get:** `SALESFORCE_LOGIN_URL`, `SALESFORCE_CLIENT_ID`,
`SALESFORCE_CLIENT_SECRET`, `SALESFORCE_INSTANCE_URL`.

RingCentral needs **no credentials of its own**: the dashboard reads the call
logs that the *RingCentral for Salesforce* app writes as Salesforce Tasks.
Confirm with your RingCentral administrator that automatic call logging is on
for every rep (history in Salesforce starts September 16, 2026).

Ask your Salesforce administrator to do the following. It gives the
dashboard **read-only** access and needs a Salesforce edition with API access
(Enterprise, Unlimited, Performance, or Professional with API add-on).

1. **A read-only integration user.** Setup → Users → New User. A *Salesforce
   Integration* user license (API only) is ideal. Give it a permission set
   with **Read** (no Create/Edit/Delete) on: Lead, Opportunity, Quote (or
   your quote object), Task, Event, EmailMessage, Account, Contact, User,
   and "View All" on those objects so it can see every rep's records. Also
   **API Enabled**.
2. **An app for the connection.** Setup → **External Client App Manager**
   (or App Manager → *New Connected App* on older orgs):
   - Enable OAuth. Callback URL can be `https://login.salesforce.com/services/oauth2/callback` (not used).
   - OAuth scope: **Manage user data via APIs (api)**.
   - Enable **Client Credentials Flow**, and set the **Run As** user to the
     integration user from step 1.
   - Save. Then open the app's **Consumer Key and Secret** (Manage Consumer
     Details; Salesforce asks you to verify your identity).
3. Values:
   - *Consumer Key* → `SALESFORCE_CLIENT_ID`
   - *Consumer Secret* → `SALESFORCE_CLIENT_SECRET` (**secret**)
   - Setup → **My Domain** → *Current My Domain URL*, e.g.
     `https://horizonstructures.my.salesforce.com` → `SALESFORCE_LOGIN_URL`
   - The address you see when using Salesforce in a browser, e.g.
     `https://horizonstructures.lightning.force.com` →
     `SALESFORCE_INSTANCE_URL` (only for "Open in Salesforce" links)
4. **Verify the field mapping** (required before any data is imported):
   1. Put the Salesforce values in Vercel and redeploy.
   2. In **Settings → Connections & data**, click **Scan Salesforce setup**.
      It lists every relevant field, its picklist values, and how often each
      value is actually used (for example which call results RingCentral
      writes). It changes nothing in Salesforce and stores nothing; only
      administrators can open it. **Download as a file** saves a copy to
      share with your Salesforce administrator (it can include user names,
      so keep it internal). Developers can produce the same report with
      `npm run sf:inspect`.
   3. In **Settings → Connections & data → Salesforce field mapping**, go
      through each section with the report (and your Salesforce admin),
      correct any field names, list the real values, and tick **Verified**.
      The four required sections are Leads, Opportunities, Quotes and Calls.
      Particularly important, and not guessed by the dashboard:
      - the product line fields on Lead and Opportunity,
      - which object holds quotes and which field means "sent",
      - the field and values RingCentral uses for call outcome (connected /
        voicemail / missed),
      - which email subjects or senders are automated,
      - which task types are real in-person conversations,
      - (optional) **Sequences**: the object behind each lead's *Sequence
        History* list (Horizon: Scheduled Sequence, c_sequence_scheduled__c;
        the names are filled in from Setup → Object Manager) and its link,
        date and status fields. Until it is verified, sequences don't count
        as first contact or follow-up. They are read from a month before
        call data begins.
5. Add a rep on **Settings → Representatives** by picking their synced
   Salesforce user (users sync even before the mapping is verified).

*Rotating:* in the app's settings, generate a new consumer secret, update
Vercel, redeploy.

---

## 5. QuickBooks Online (official sales)

**What you get:** `QUICKBOOKS_CLIENT_ID`, `QUICKBOOKS_CLIENT_SECRET`,
`QUICKBOOKS_REDIRECT_URI`, `QUICKBOOKS_ENVIRONMENT`, `TOKEN_ENCRYPTION_KEY`.

1. Go to https://developer.intuit.com, sign in with the Intuit account that
   administers Horizon's QuickBooks, and **create an app** for *QuickBooks
   Online and Payments* with the **Accounting** scope only.
2. In the app's **Keys & credentials** (Production): Intuit asks a short
   compliance questionnaire before issuing production keys. Then:
   - *Client ID* → `QUICKBOOKS_CLIENT_ID`
   - *Client Secret* → `QUICKBOOKS_CLIENT_SECRET` (**secret**)
   - Add the Redirect URI `https://horizon-sales-dashboard.vercel.app/api/quickbooks/callback`
     (the dashboard's address + `/api/quickbooks/callback`), and put the same
     value in `QUICKBOOKS_REDIRECT_URI`.
   - `QUICKBOOKS_ENVIRONMENT` = `production` (use `sandbox` only with a test
     company and the Development keys).
3. `TOKEN_ENCRYPTION_KEY`: generate with
   ```bash
   openssl rand -base64 32
   ```
   and paste into Vercel. It encrypts the stored QuickBooks tokens. If it is
   ever changed, reconnect QuickBooks.
4. Redeploy, then as an administrator open **Settings → Connections & data →
   QuickBooks → Connect QuickBooks**, sign in to Intuit and approve.
5. With the bookkeeper, fill in **How QuickBooks transactions become deals**:
   where the sales rep is recorded (QuickBooks Online has no built-in rep
   field on invoices; usually a custom field), how a deposit invoice and its
   final invoice are tied together, and whether sales tax counts. Tick
   **Verified**.

   *Horizon's books:* the rep is the custom field **Rep**. It is a dropdown,
   and QuickBooks reports the option's position (1, 2, … 13), not its label,
   so the rep table in step 6 shows numbers; the labels are in QuickBooks
   under Settings → Custom fields → Rep. Big jobs are one estimate billed by
   several progress invoices, so choose **The estimate it was
   progress-invoiced from**; invoices not made from an estimate stay one deal
   each.
6. After the next sync, match each QuickBooks rep value to a rep in the
   table that appears, then click **Use QuickBooks for dollars sold**. Until
   then, dollars sold come from Salesforce closed-won opportunities and are
   labelled *provisional* everywhere.

*Rotating:* regenerate the client secret in the Intuit app, update Vercel,
redeploy. To cut access immediately: Settings → Disconnect (this also
revokes the token at Intuit).
