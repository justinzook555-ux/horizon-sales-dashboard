# Metric definitions

Every number on the dashboard follows the rules below. Values in *italics*
are configurable in **Settings → Business rules**; the defaults shown are
starting points and are marked there as *developer default* until
management confirms them. The code for each metric is in
`src/lib/metrics/` (one file per metric) and is covered by tests in `tests/`.

## Ground rules (all metrics)

- **Who is counted.** Only active reps on the roster, identified by
  Salesforce User Id. Mark Zook and Nicole Bucala are permanently excluded
  from every metric, total, average, benchmark, leaderboard and export.
  Records owned by anyone else are not counted.
- **Team figures combine records, they don't average reps.** A team
  percentage is (all reps' numerators) ÷ (all reps' denominators). Team
  average deal size = total dollars ÷ number of unique deals.
- **Time.** All dates are in *America/New_York*. Business days are
  *Monday–Friday*, *8:00–17:00*, excluding the *company holiday list*.
- **Missing data is never zero.** RingCentral call logs exist only from
  *September 16, 2026*. Call-based measures for earlier dates show N/A; a
  range that starts earlier is clipped and labelled. An unmapped field (for
  example call outcome) shows N/A, not 0%.
- **Small samples.** A percentage based on fewer than *10* records is shown
  but not given a status color and not ranked. An average deal size needs at
  least *3* deals.
- **Duplicates.** Calls with the same telephony session id are counted once.
  Several quotes (revisions) on one opportunity count as one quoted
  opportunity in win rate; "quotes sent" counts every version (see section
  1). Several QuickBooks transactions for one order (deposit,
  installments, final invoice) count as one deal.
- **Who gets credit for contact.** By default *a call or email by any user*
  counts as contact on a rep's lead or quote; the lead or quote stays with
  its current Salesforce owner.
- **What counts as an activity.** Automated, marketing, auto-reply and
  system-generated emails, and administrative tasks, don't count, with one
  exception: automated emails such as sequences count as follow-up (see
  Follow-up compliance). Administrative tasks never count.
- **Calls logged by hand.** A call a rep logs in Salesforce with "Log a
  Call" (not through RingCentral) counts as an outbound call with unknown
  result and no length. It is dated by the day the rep chose, no later than
  when it was logged. Read from 16 December 2026, back to 90 days before
  call data begins.
- **Calls with nothing attached.** RingCentral logs some calls with no
  lead, contact, account or opportunity. Such a call is linked by its phone
  number (the number dialed, or the caller's number) to the lead or
  customer with that number: Lead Phone and Mobile, and each opportunity's
  Account Phone and Contact Phone and Mobile, compared as 10 digits. A lead
  and the account it became are one customer. A number on more than *3*
  customers is too uncertain and isn't matched. A call attached in
  Salesforce always keeps its own link. Nothing is written to Salesforce.
  Data checks shows how many calls were attached in Salesforce, matched by
  number, or still linked to nothing.

## Status colors

| Color | Meaning |
|---|---|
| Green "On target" | At or better than the target. |
| Amber "Near target" | Worse than target by no more than *10%* of the target. |
| Red "Below target" | Worse than that. |
| Gray "N/A" | No target, no value, informational measure, or too small a sample. |

The status is always shown as an icon and a word, never color alone.
Targets resolve in this order: the rep's own target, then their product
line's (primary line first), then the company's. A team sales target is the
sum of each rep's own target; if any rep has none, the team target is
unknown rather than understated.

## 1. Quote win rate

- **Cohort:** every opportunity whose **first quote was sent** in the date
  range ("sent" is the mapped sent-date field, or the created date).
- **Count win rate** = won ÷ (won + lost + still open) among cohort
  opportunities, judged on their eventual outcome whenever they closed.
- **Dollar win rate** = won quoted dollars ÷ total quoted dollars, using the
  *latest revision's* amount.
- **Quotes sent, revisions included:** every quote version sent in the
  selected dates. At Horizon each version is a PDF saved in the
  opportunity's Files (Quotes mapping: "Each quote version sent is saved as
  a PDF"), dated when it was saved. PDFs saved after the end of the day the
  opportunity was won or lost are paperwork and ignored. The first version
  is dated from the quote record (the opportunity's created date). Win rate
  still counts each opportunity once.
- **Maturity:** quotes younger than *90 days* are an *immature cohort*,
  reported separately and not in the rate. If every quote in the selected
  range is still immature, the card shows the most recent mature cohort and
  says which dates it covers ("Quotes sent …").

## 2. Speed to first contact

- From **lead creation** to the **first logged outbound call** (any outcome
  or length, voicemail included), **personal outbound email**, or the lead
  being **put on a sequence**, on the lead or on the opportunity, contact or
  account it converted into. Measured in **business hours**.
- **Sequences** (management decision, 16 December 2026): a lead that asks
  for pricing and is put on a sequence has been contacted, whether its
  messages have been sent or are still scheduled. The dashboard reads each
  lead's *Sequence History* (Salesforce object Scheduled Sequence;
  Connections & data → Sequences). Records with status *Sent* or
  *Scheduled* count; the lead was put on the sequence when they were created
  (the messages of one sequence are created together). It counts from the
  lead's arrival day on, at the lead's arrival at the earliest. Settings →
  Rules → First contact can switch this off. Other automated emails never
  count as first contact.
- A lead arriving after hours or on a non-business day starts the next
  business morning.
- **Same-day contact rate** (headline, goal *90%*) = leads contacted by close
  of the business day they arrived ÷ leads whose outcome is known (contacted,
  or the same-day deadline has passed). Brand-new leads are not counted as
  failures.
- Also shown: median and average business hours, next-day, later, and still
  uncontacted counts.

## 3. Follow-up compliance

- For each quoted opportunity (first quote sent in range), three windows
  measured from the first quote:
  - *Within 2 business days* (business days 0–2, ending at close of business),
  - *Around day 7* (calendar days 5–9),
  - *Around day 14* (calendar days 12–16).
- **Qualifying activity:** *outbound calls* and *personal emails* (on by
  default); *logged in-person conversations* (on); *sending a revised quote*
  (on; needs quote PDFs); *connected inbound calls* (off); *automated emails
  such as sequences* (on), including the messages in the lead's *Sequence
  History*, sent or scheduled, dated by *Scheduled Date (Time)*: a scheduled
  message counts once that time has come. Being put on a sequence is not a
  follow-up by itself. Only messages that can reach a quote are read: ones
  Salesforce links to an opportunity, account or contact, and ones on a lead
  that has converted (the sync links those to the opportunity it became).
  Messages on leads that never converted are left out, which keeps the
  dashboard fast. The windows always run from the first quote: a
  revision doesn't restart them.
- **When only a phone call counts** (management decision, December 2026):
  on a *3-D builder quote* (its opportunity, or the lead it came from, is
  marked by the fields chosen under Connections & data), and once the
  customer has had a *phone conversation* (a connected call longer than the
  talk-before-quote length, or a logged in-person conversation), at any time
  before or after the quote. From then on emails and revised quotes don't
  count; outbound calls (voicemail included) and logged conversations do. The
  conversation call itself counts when it was outbound. The detail list
  shows "Phone call needed" and why.
- **One activity satisfies at most one window.** Windows are filled in
  order, each taking the earliest unused qualifying activity inside it.
- **Excluded:** a window for an opportunity won or lost before the follow-up
  was due (closed before the window opened, or inside it before any
  follow-up).
- **Headline** = quotes that **passed** ÷ quotes whose windows have all
  closed. A quote passes when *any one* applicable window has a qualifying
  follow-up (management decision, 16 December 2026; Settings → Rules, "One
  window is enough to pass follow-up", can require every window instead).
  A quote that passed early is still only judged once all its windows have
  closed, so recent figures aren't inflated by early passes. Each window's
  own rate, and the share that met every window, are also shown. A window
  still open is "in progress" and joins the rate when it closes. With one
  window enough, the Action Center stops asking for follow-up on a quote
  once it has passed, and lists a miss only when every window has closed
  without one.
- **Historical comparison (benchmark):** the brief's figures (David 12.8%,
  Denise 19.8%) were call-based: *any outbound call within 14 days*. That
  measure is shown separately as "Historical measure: outbound call within
  14 days" so it can be compared like-for-like. It is not the same as full
  milestone compliance.

## 4. Talk after quote

Called "customer engagement" until 16 December 2026, when management
renamed it and set the call length (the scorecard key is still
`engagement`, so existing targets carry over).

- A quoted opportunity passes if, within *14 days* after the first quote,
  the customer had a **real conversation** with the rep: a **connected call
  longer than *60 seconds*** (either direction; the same length as talk
  before quote), a **customer email reply** (an email conversation counts
  just as well as a call), or a **logged conversation**.
- Calls of 60 seconds or less, unanswered or voicemail calls, and automated
  emails don't count.
- Rate = quotes that passed ÷ quoted opportunities whose 14-day window has
  closed.
- **Historical comparison:** the brief's figures (David 14.6%, Denise 22.6%,
  proposed target 25%) were call-only ("any logged call within 14 days"),
  shown separately as a historical measure.

## 5. Talk before quote

- Share of **customers quoted** whose rep talked to them **before the first
  quote**. Management decision (16 December 2026), each part a setting under
  Settings → Rules → Talk before quote:
  - any logged **outbound call**, whatever its length (it may have reached
    voicemail), including a call logged by hand with "Log a Call";
  - an **answered inbound call**, whatever its length;
  - a **personal email from the rep**, except on a **3-D builder** quote,
    which needs a call;
  - a connected call longer than *60 seconds* or a logged conversation
    always counts. Automated emails, sequences included, never count.
  (The specification asked for connected calls over 60 seconds only.)
- **Each customer counts once**: quotes whose opportunities share a lead,
  contact or account are one customer (a customer who asked twice and got
  two quotes needs one conversation), judged by their first quote in the
  period, with the activity of all of them. If any of them is a 3-D builder
  quote, a call is needed.
- Looks at the opportunity and the lead it came from (and that lead's
  contact/account).
- Opportunities whose history starts before call data exists are
  **excluded** (we can't know whether a call happened), not counted as
  "no conversation". The number excluded is shown.
- Each customer without a conversation shows **what was found**: a call or
  email before the quote that doesn't count and why (for example a missed
  inbound call, or an email on a 3-D builder quote), the first call or
  email after the quote, or nothing linked to the customer at all.

## 6. Dollars sold and average deal size

- **Source:** QuickBooks Online once connected, mapped and verified
  ("official"); otherwise Salesforce closed-won opportunity amounts, always
  labelled **provisional**.
- QuickBooks: invoices and sales receipts, minus credit memos and refunds
  grouped with the same deal; *sales tax excluded*. Transactions are tied
  to reps and grouped into deals by the mapping in Settings (nothing is
  assumed). A deal is dated by its earliest transaction. A deal that nets to
  zero or less (fully credited) is not a sale.
- **Average deal size** = total dollars ÷ unique deals.
- Monthly targets are scaled to other date ranges by business days.
- The brief's $415,000/month and $51,049 average deal are David/Denise
  (Barns, Sheds) reference figures; they are not applied to other reps
  automatically.

## 7. Calls and talk time

- Calls are RingCentral call logs in Salesforce, de-duplicated, for dates
  from *September 16, 2026*, plus calls logged by hand (counted as
  outbound; they have no length, so they add nothing to talk time).
- **Per week** figures are per rep per five-day work week:
  total ÷ (reps × business days with call data ÷ 5).
- Shown: outbound calls, connected calls longer than *60 seconds*, inbound
  calls, talk time (sum of connected-call durations), and missed or
  voicemail share of inbound calls.
- Reference figures from the brief: 27 outbound, 11.5 connected over 60s,
  14 inbound, 105 minutes talk, 40% missed/voicemail per rep per week;
  proposed target 35 outbound.

## Comparisons on rep pages

- **Own baseline:** the rep's last *90 days* (win rate uses the 90 days
  ending 90 days ago, so the quotes are mature). A suggested target
  (*+10%*) is shown as a suggestion only; it is never applied.
- **Previous period:** the same length immediately before.
- **Peers:** reps who share the rep's primary product line; **team**; and
  the **top peer** (highest qualifying peer).

## Leaderboards

Ten separate rankings, one measure each; there is no combined score.
Percentages need *10* records and averages *3* deals to be ranked; others
are listed as "not enough data". Reps see only the leaderboards management
allows (*dollars sold, outbound calls, connected calls, talk time* by
default).
