# Setup: credentials and where to get them

**Rule one:** credentials are typed only into Vercel's *Environment
Variables* screen (plus `CRON_SECRET` and `APP_URL` as GitHub *Actions
secrets*, see Deployment). The code repository is public, so a secret typed
anywhere else in it would be visible to anyone. Never paste a key, secret or
password into chat, email, a ticket, a spreadsheet, or any file that is
committed. If one leaks, rotate it (instructions per service below).

`.env.example` lists every setting by name. Settings → Connections & data
shows which ones are set, but never their values.

The order below is the order to do things in. Menu names change from time
to time at each provider; if a label differs slightly, look for the closest
match.

---

## 1. Supabase (database, sign-in, history)

**What you get:** `SUPABASE_URL`, `SUPABASE_ANON_KEY` (or
`SUPABASE_PUBLISHABLE_KEY`), `SUPABASE_SERVICE_ROLE_KEY` (or
`SUPABASE_SECRET_KEY`). The dashboard also accepts the `NEXT_PUBLIC_`
versions of the first two.

1. **Create and connect the database (easiest through Vercel):** in the
   Vercel project, **Storage → Create Database → Supabase**, Free plan, an
   eastern US region, then connect it to the project with all environments.
   Vercel fills in the settings above by itself, so no key is copied by
   hand. Any "public prefix" it asks for doesn't matter: the dashboard only
   talks to Supabase from the server. Then click **Open in Supabase** for
   the steps below.
   *(Alternative: create a project at https://supabase.com and copy the
   Project URL, the anon/publishable key and the service_role/secret key
   from Project Settings → API Keys into Vercel's Environment Variables
   under the names above.)*
2. Create the tables: open **SQL Editor**, and run each file in
   `supabase/migrations/` **in order** (open the file on GitHub, use **Copy
   raw file**, paste it into a new query, click **Run**):
   1. `20261211000001_core_schema.sql`
   2. `20261211000002_row_level_security.sql`
   3. `20261211000003_seed_reference.sql`
3. Redeploy in Vercel (Deployments → ⋯ → Redeploy) so the dashboard picks up
   the connection.
4. **Authentication → Sign In / Providers**: keep **Email** on, and turn
   **off** "Allow new users to sign up". Only people an administrator adds
   can sign in.
5. **Authentication → URL Configuration**: set *Site URL* to the dashboard
   address (`APP_URL`, see Deployment) and add
   `APP_URL/auth/callback` to *Redirect URLs*.
6. **Authentication → Email Templates → Magic Link**: so the link works even
   when opened on a different device than the one it was requested on,
   change the link in the template to:
   ```
   {{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&type=email
   ```
   (The default link also works, but only in the same browser.)
7. **Recommended: Authentication → Emails → SMTP**: connect the company's
   email service. Supabase's built-in sender is limited to a few emails per
   hour.

*Rotating:* Project Settings → API → regenerate the key, then update it in
Vercel and redeploy.

---

## 2. App address and cron secret

- `APP_URL`: the dashboard's web address, e.g.
  `https://horizon-sales-dashboard.vercel.app` or a company subdomain. No
  trailing slash.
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
- `DATA_MODE`: `live` (set when the Vercel project is created). Without it
  the site shows labelled demo data with no sign-in, which must not be
  published.

---

## 3. First administrator

Give yourself access once, entirely in Supabase's own screens (nothing to
install):

1. **Authentication → Users → Add user → Create new user.** Enter your work
   email and any long password (it is never used: sign-in is by emailed
   link), tick **Auto Confirm User**, and click **Create user**.
2. **SQL Editor → New query.** Paste the following, change the email (twice)
   and the name to yours, and click **Run**:
   ```sql
   insert into public.app_users (id, email, name, role, active)
   select id, lower(email), 'Your Name', 'admin', true
   from auth.users
   where lower(email) = lower('you@horizonstructures.com')
   on conflict (id) do update set role = 'admin', active = true;

   insert into public.audit_log (actor, action, detail)
   values ('Supabase SQL editor', 'user.create_admin', 'you@horizonstructures.com made administrator');
   ```
   It should report success. If the dashboard later says you have no access,
   the email typed here didn't match the user created in step 1.
3. Open `APP_URL/login`, enter your email, and click the link you receive.

(Developers with Node.js can do the same with
`npm run setup:admin -- you@example.com "Your Name"` and a `.env.local`
holding the Supabase values.)

Everyone else is then added in **Settings → Users** (no email is sent until
they request a sign-in link). Reps must be linked to their Salesforce user.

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
      - which task types are real in-person conversations.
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
   - Add the Redirect URI `APP_URL/api/quickbooks/callback`, and put the same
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
6. After the next sync, match each QuickBooks rep value to a rep in the
   table that appears, then click **Use QuickBooks for dollars sold**. Until
   then, dollars sold come from Salesforce closed-won opportunities and are
   labelled *provisional* everywhere.

*Rotating:* regenerate the client secret in the Intuit app, update Vercel,
redeploy. To cut access immediately: Settings → Disconnect (this also
revokes the token at Intuit).
