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
- **Duplicates.** The same call leg logged twice (same telephony session
  id, same person, same direction) is counted once. Other legs of one call
  are handled as in section 7 ("One call, several phones"). Several quotes (revisions) on one opportunity count as one quoted
  opportunity in win rate; "quotes sent" counts every version (see section
  1). Several QuickBooks transactions for one order (deposit,
  installments, final invoice) count as one deal.
- **Who gets credit for contact.** By default *a call or email by any user*
  counts as contact on a rep's lead or quote; the lead or quote stays with
  its current Salesforce owner. Talk before quote is the exception: only the
  quote rep's own contact counts (see section 5).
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

## The scoreboard (points)

Every green circle earns one point. Each salesperson gets one circle per
category that counts toward the score; the number under the circle is the
figure it was judged on. A category counts when management has verified
it (Settings → Scorecard & targets) **and** at least one salesperson could
be scored in it for the dates picked (an approved target and enough
records). A verified category nobody can be scored in yet waits under
"Other metrics" and comes back to the board by itself once someone can;
this changes no score, since such a category adds no points earned or
counted.

Header: "78% TEAM SCORE · 36 of 46 points earned · GOAL 90% • 6 MORE
POINTS NEEDED · Every green circle earns one point." Circles: green with a
white check, red with a white X, plain gray when not counted. The small
arrow beside each heading sorts the board by that column.

- **Green** = target met, 1 point. **Red** = missed, 0 points. **Gray** =
  not counted (too few records, no records, no approved target, or the
  category isn't verified). Gray circles are left out of both the points
  earned and the points possible; they are never a miss. The header says
  why, e.g. "2 excluded due to insufficient data • 46 counted".
- **Unclear call logs never make a circle gray** (management decision,
  23 Dec 2026). When some call logs can be read
  more than one way and another reading would give a different result
  (section 7), the circle is judged on the number shown under it, which
  follows the call-counting rules above (for example, logs that may be
  copies of one call count once). Its hover adds: "Judged on the number
  shown. Some call logs can be read more than one way (…), and another
  reading would give a different result." The range stays on the records
  list and reports.
- **Possible points** = salespeople × categories counting (for example
  8 × 6 = 48). **Counted** = green + red. **Score** = earned ÷ counted.
- **Team goal** (default 90%): points needed = earned rounded *up* to
  90% of the counted points (e.g. 90% of 46 = 41.4 → 42). The goal is met
  only when the earned points reach that number, never because a rounded
  percentage shows 90%.
- **The number always agrees with the color.** A circle is judged on the
  number as shown: percentages and weekly figures to one decimal (talk time
  to a tenth of an hour), counts whole. A percentage within 2 points of its
  target shows its decimal (58.2%), so a red circle never shows a number
  that looks met.
- **Weekly averages.** Calls and talk time are per five-day week: total ÷
  working days so far in the period (today included) × 5. Over anything but
  one full week the heading says "avg.".
- **What earns the point.** Hovering a red circle shows what would turn it
  green, worked out with the same comparison: for weekly figures, how many
  more calls (or minutes) today reach the pace, and what finishes the period
  at target, given as an average per remaining working day (the amount
  still needed ÷ the working days left, today included when it is one,
  rounded up); for rates, how many of the open records must succeed, then how
  many new ones in a row (assuming no other misses). Once a period, or the
  quotes a category judges, can no longer change, it says so instead.
- **Big score color:** green 80% and up, yellow 70–79%, red below 70%.
- **Could earn a point** (salesperson pages' next actions): the
  salesperson's circle in that category is red but can still turn green,
  and the item is still within its deadline (a returned call always adds to
  outbound calls). The Action Center shows the last touch instead (below).
  Each item separates what earns the point now (the bold line) from what
  keeps the rest of the period on target (marked "Rest of the period").
  Red circles that can no longer change are listed under "Already missed
  this period" and are never offered as something to make up.

The team page, rep pages, TV mode, leaderboard and exports all read the
same scores.

### Clicking a circle or a column: the records list

Clicking a circle opens that category's detail page for the same dates
and salesperson; clicking a red circle opens it showing only the records
that need attention. Action items done opens the Action Center instead.

- **The list follows the selected dates.** It shows what happened in the
  dates picked on the dashboard, even where the score has to judge older
  quotes (below), so the names line up with the week being looked at.
- **Needs attention** (one button above the list) cuts it down to:
  - Win rate: quotes still open (not won or lost).
  - First contact: leads not reached the same day.
  - Follow-up: follow-ups missed.
  - Talk before quote: quotes sent with no conversation first.
  - Outbound calls and talk time: missed inbound calls nobody has called
    back yet.
- **What the score judged.** Win rate and follow-up are scored on quotes
  old enough for their deadlines to have passed (sections 1 and 3), which
  for a recent week means older quotes. "Show the quotes the score judged"
  switches the list to exactly those; a second click goes back.
- **Sorting.** Click any column heading to sort by it (dates by date,
  amounts by amount, names A to Z); click again to reverse. Blank cells go
  last. Lists show the newest 300; the export has every row.

What each list shows:

| Category | One line per | In the selected dates when |
|---|---|---|
| Win rate | quoted opportunity | its first quote was sent |
| First contact | lead | it was created |
| Follow-up | quote and follow-up window | the window's last day falls in them |
| Talk before quote | quote | it was sent |
| Outbound calls, talk time | call | the call happened |

The follow-up list says, for each missed window, what happened since: a
later follow-up, an earlier one, the next window still open, or none. The
calls list names the customer (from the Salesforce record, or matched by
phone number), the result, and for a missed inbound call whether and when
someone called back; a "Calls by day" table sits below it.

### The office TV scoreboard

The TV shows the team score and each salesperson's points, with the same
scores, colors and order as the team page (this month so far, whole team).
Nothing else: no categories, no customers, no buttons.

- **Updates five times a working day:** 8:00, 10:00, 12:00, 2:00 and
  4:00 Eastern (daylight saving followed; weekends and the holidays in
  Settings skipped). Each update first makes sure a Salesforce sync
  finished after the update time (waiting for one already running rather
  than starting a second), then computes the board once and saves it.
  Every TV shows that saved update until the next one, so the screen
  doesn't change in between, and a TV switched on at 11:30 shows the 10:00
  results.
- **Footer:** "Updated 10:02 AM • Next update 12:00 PM": the time the
  update actually finished, and the next update time (8:00 AM the next
  working day after the 4:00 update).
- **When an update fails** (Salesforce or the database not answering), the
  previous results stay on screen and it tries again about every six
  minutes. Twenty minutes after a missed update time the footer quietly
  says the update is delayed. The TV keeps the last results through an
  internet drop and catches up when the connection returns.
- **One build per update:** the daytime refresh and every TV ask for the
  update, but only the first one builds it; the others wait for the saved
  result. The dashboard's own refreshes are unchanged.
- **Who can see it:** a signed-in person (Esc goes back to the dashboard),
  or a TV opened with the TV link the administrator makes in Settings →
  Representatives → TV display. The TV link opens the TV scoreboard only.
  "Replace TV link" or "Turn off" signs out every TV using it, and so does
  changing ADMIN_PASSCODE.
- **Rep names:** first names; a last initial (or the full name) only when
  two people share a first name. A gray dash means no points could be
  counted for that person yet.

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
  reported separately and not in the rate. Age is counted in whole days
  (Eastern): a quote sent any time on Sep 18 is judged from the start of
  Dec 17, so every page, and the same page later that day, judges the same
  quotes on the same records. If every quote in the selected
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
- **Each lead's deadline** (the maintainer's decision, 18 December 2026;
  Settings → Rules → Same-day contact deadline):
  - arriving during business hours **before lunchtime** (*12:00 noon*): by
    **close of that business day**;
  - arriving **at or after lunchtime**: within 24 hours, by the **same time
    on the next business day**, so days off don't use up the time (Tuesday
    2:00 PM is due Wednesday 2:00 PM; Friday 2:00 PM is due Monday 2:00 PM);
  - arriving after hours or on a non-business day: it counts as arriving
    when the office next opens (before lunchtime), so it is due by close of
    that day, as before.
  - The lunchtime rule covers leads that arrived **on or after its start
    date** (*19 December 2026*, the day after it went live). Earlier leads
    keep the old rule, due by close of the business day they arrived, so
    past weeks' figures don't change. Moving the start date in Settings
    re-scores the leads in between; changing the cutoff time re-scores
    every lead since the start date.
  - The Action Center's *Contact this new lead* items use the same deadline,
    so the list and the score agree.
- **Same-day contact rate** (headline, goal *90%*) = leads contacted by their
  deadline ("on time") ÷ leads whose outcome is known (contacted, or the
  deadline has passed). Brand-new leads are not counted as failures.
- Also shown: median and average business hours, up to a business day late
  (by close of the business day after the deadline's), later, and still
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

**Not part of the score since 17 December 2026**: management replaced it
with Action items done (below). It is still worked out and shown as a
supporting figure: rep pages, the leaderboard, the team table, reports and
Data checks. Its data mark (Settings → Scorecard) is kept when that form
is saved, because the Action Center only lists talk-after-quote items once
that data is marked verified.

Called "customer engagement" until 16 December 2026, when management
renamed it and set the call length (the key is still `engagement`).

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

## 4a. Action items done (score category)

Management's decision (17 December 2026): this category took the place of
talk after quote on the scoreboard. Its target is set in Settings →
Scorecard & targets, like every target. It reads the Action Center's own records (below).

Management's decision (18 December 2026): the figure shows how much of the
salesperson's Action Center list for the selected dates is done, as it
stands now, so it can't read 100% while open items remain.

- **The period's list** (per salesperson):
  - every item **due in the period** (a postponed item: on the day it was
    postponed to), whether its deadline has passed yet or not; and
  - overdue items **carried in**: due before the period and still on the
    list when it began, that is, not yet done or taken off by then (or
    added to the list during the period). These are the Action Center's
    "overdue" items. An overdue item therefore counts in every period it
    sat on the list: on its due day, and in each later day or week until
    it was done.
- **Rate** = items done ÷ items on the list, × 100.
- **Done** = **Verified Complete** (the data proved it, also when the
  proof arrived after an explanation), or **explained and approved** by
  the administrator. Late still counts: an item done after its deadline
  counts as done; one done ahead of its deadline counts too.
- **On the list, not done yet** (in the total, not in the done count):
  - still open with its deadline passed ("overdue"), or still open with
    its deadline later in the period ("due later"); this includes items
    reopened by management, waiting on a clarification, or back from
    Follow Up Later;
  - explained but still waiting for review (Pending Review, Pending
    Verification, or answered a clarification request), until approved;
  - taken off the list for being more than 30 days old.
- **Not on the list:** items due after the period, or postponed past it;
  overdue items done (or explained) or taken off before the period began;
  items the work no longer needs (Salesforce closed the record first,
  such as a lead closed or a quote won or lost; the next follow-up window
  replaced it; the record or the salesperson left the data; a "Return this
  missed call" item whose call turned out to be answered on another phone,
  or a second log of a call, see section 7); "Check this call" items for a
  log that may be a second log of a call already counted (section 7);
  items kept
  off salespeople's lists because their data isn't marked verified; and
  other salespeople's items.
- **Call logs unclear:** an item is unclear when it is a call back for, or
  a lead or quote touched by, a call whose logs can be read more than one
  way, or when whether it was called back rests on a later log that may be
  part of the same call (section 7). A call that would need a call back
  under some reading only, with no item for it, is unclear from the
  period's start less the 7-day missed-call look-back to the period's end.
  The figure is then a range, from every unclear item not done to every one
  done. The circle is judged on the figure shown; when the two ends fall on
  different sides of the target, or the clear items alone don't reach the
  minimum, its hover says another reading would give a different result
  (management decision, 23 Dec 2026: no gray circles for call logs).
- **Empty list:** no figure (not 0%, not 100%); the circle isn't counted.
- **Today, early in the day:** items due later today are on the list as
  "due later", so the figure starts low and rises as the day's work is
  done; it reaches 100% only when nothing on the list is left.
- **When an item left the list:** the time it was completed (checked off,
  explained, or proved by the data), or for an item taken off, the time
  it was closed. If that time is unknown, the item counts on its own due
  day only.
- **Product lines:** an item follows its lead's or quote's product line.
  A returned call from a number that matches no lead or quote has none, so
  it counts only with "All product lines".
- **When it starts:** the Action Center's records begin on 9 December 2026
  ("Daily checklist starts from"), so earlier periods show no figure.
- **Minimum:** like the other rates, a salesperson needs at least 10
  items on the period's list for the circle to count.
- **What each salesperson's cell shows:** the period's list split by
  where each item is now, adding up to 100%:
  - **% done** (the number under the circle, which the point is judged
    on);
  - **% left**: still to do in the Action Center, meaning My Actions
    (including questions from management and items back from Follow Up
    Later) or Scheduled (postponed to a later day inside the period);
  - **% pending review**, only when there are any: completed by the
    salesperson and now in the Completed tab as Pending Review, Pending
    Verification or Clarified (and in the manager's Needs My Review). Not
    in the Action Center to do, and not done until approved or proved;
  - **% taken off**, only when there are any: taken off the Action Center
    as too old. No longer anywhere to do; counted as not done.

  So "45% done, 36% left" means 45% of the list is done and 36% is still
  waiting in the Action Center; the rest is pending review or taken off,
  and the cell says which. The score still judges % done only. An empty
  list shows "—" and no split.
- **Rounding never hides an item:** only a list that is all done shows
  100% done, and a share with any items never reads 0%: where the usual
  rounding would reach 100% or 0%, the figures get one decimal (199 of
  200: 99.5% done, 0.5% left), and past that a bound (9,999 of 10,000:
  ">99.9%" done, "<0.1%" left; 1 of 10,000: "<0.1%" done). % done is
  rounded as the circle always has; the rest of the list is then shared
  out between left, pending review and taken off so the figures add up to
  100% (largest remainders first). The same % done is shown on the
  leaderboard and in the list of categories not counting toward the
  score.
- **What the circle's details say:** "Done", "Left" (with how many are
  overdue and due later), "Pending review" and "Taken off" when there are
  any, each with "K of M", all to one decimal, then "On the list" (M,
  split into items due in the period and overdue items carried over).
- **How it lines up with the Action Center:** "left" for Today is the
  salesperson's My Actions items in Today and Overdue (with questions
  from management due by today), excluding Upcoming items due after
  today. For a longer period it also includes Scheduled items postponed
  to a day inside it. Both use the same verified-data and product-line
  filters. The dashboard reads the stored items at most once a minute,
  so a check-off can take a minute to show.
- **How fresh:** check-offs, explanations and approvals count on the next
  page view. Without anyone opening the Action Center, the dashboard brings
  its stored items up to date in the background every few minutes (items
  the data now proves, new items, items that aged out), and re-reads them
  at most once a minute.
- **Clicking the category** (scoreboard heading or a rep's circle) opens
  the Action Center for that salesperson and product line.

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
- **Only the quote rep's own contact counts** (management decision, 18
  December 2026; Settings → Rules → Talk before quote → "Only the quote
  rep's own calls and emails count"). A call, email or logged conversation
  by anyone else (another salesperson, or office staff) doesn't count, even
  when it is on the same customer, contact or account. The quote rep is the
  quote's current Salesforce owner, so if a quote was reassigned, the
  earlier owner's contact no longer counts for it. With the setting off,
  "Contact by any user counts" decides, as for the other measures.
- **Each customer counts once**: quotes whose opportunities share a lead,
  contact or account are one customer (a customer who asked twice and got
  two quotes needs one conversation), judged by their first quote in the
  period, with the activity of all of them. If any of them is a 3-D builder
  quote, a call is needed.
- Looks at the opportunity, the lead it came from, and their contact and
  account: a call or email logged on any of them counts (one logged on
  another deal counts when Salesforce records the same account on it), as
  long as the quote rep made it.
- Opportunities whose history starts before call data exists are
  **excluded** (we can't know whether a call happened), not counted as
  "no conversation". The number excluded is shown.
- Each customer without a conversation shows **what was found**: a call or
  email before the quote that doesn't count and why (for example a missed
  inbound call, an email on a 3-D builder quote, or an email by someone
  other than the rep), the first call or email after the quote, or nothing
  linked to the customer at all.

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
- **One call, several phones (21 Dec 2026).** RingCentral logs a call once
  per phone it reached; every leg is its own Salesforce task. The dashboard
  *assumes* that legs with the same telephony session id (Call Object
  Identifier) are legs of one call. That is not proven: RingCentral's
  Salesforce guide describes CALL_UNIQUE_ID only as the id "for the RC app
  to identify the call log ticket", which doesn't establish leg or session
  identity. RingCentral's call log definitions: *Accepted* means answered on
  that phone; *Stopped* means the attempt stopped because another phone
  answered. Horizon's mapping counts Accepted and Answered as connected and
  Stopped as missed. So, under that assumption:
  - Different people's legs of one call are different work and each counts:
    an answered call and its answered transfer both count, each with its own
    talk time, and a voicemail left on a second person's phone keeps its
    "Return this missed call" item.
  - A leg that wasn't answered, when another leg of the same call was
    answered or took a voicemail, is left out of the shown figures: it isn't
    a call, a missed call or a call-back item for that person. This covers a
    teammate's "Stopped" ring of a queue call and a "Stopped" leg to the
    office line that another phone picked up. Because the session-id
    assumption isn't proven, the ranges below also count such a leg as a
    call of its own, and when it could still need a call back and no listed
    item covers it, it is listed as "Check this call, then return it if
    needed".
  - A call that rang several phones and was answered nowhere, with no
    voicemail, counts once in the shown figures, as one missed call (the leg
    with the most links of its own, then the lower id). The ranges also
    count each other leg as a missed call of its own. This pick only decides
    who is asked to check the call: its call-back item counts in nobody's
    Action items done, and missed calls aren't scored, so being picked never
    counts against that salesperson (approved by management, 23 Dec 2026).
  - Legs with an outcome the mapping doesn't recognise are kept: nothing
    shows they weren't answered. Logs with no owner count for nobody and
    never remove anyone else's leg.
  - The result doesn't depend on the order records are read in.
- **One person, several logs of one call.** One person can have several
  logs with the same session id and direction (or, without a session id,
  the same minute, length and number). Nothing stored tells one leg logged
  twice ("copies") from separate legs (e.g. a call transferred back to
  them): the same outcome and length don't prove copies, and different ones
  don't prove separate legs. The dashboard works out both readings, and
  every mix of them (each such group read either way, independently):
  - Shown figures count them once (the log with a known outcome, answered
    first, then the most links, then the lower id). Where the other reading
    would change a call count or talk time, the figure says
    "Provisional" and gives the other reading's numbers. Such a range is
    shown even when its low end is 0 ("0 to 1 outbound calls"), and is never
    left out to keep a line short. When both ends round to the same figure
    it says so ("about 12 talk minutes either way", "1.6 hours either
    way"). Talk under 3 minutes under both readings has no range at a tenth
    of an hour, so the hours line gives it in whole minutes instead, rounded
    as in the Calls note ("1 to 2 talk minutes", "1 talk minute either way",
    or, both under half a minute, "0 talk minutes either way"). Scorecard
    rows, the biggest gaps, metric pages and both exports show the same line.
  - Counts and talk time only grow from "copies" to "separate legs", group
    by group, so every mix lies between the two readings. Outbound calls
    and talk time per week are judged on the figure shown (copies counted
    once); when the two readings fall on different sides of the target, the
    circle's hover says so (management decision, 23 Dec 2026; before that
    such a circle was gray, "Call logs unclear"). Ratios (e.g. the inbound answer rate) don't
    lie between the readings (a mix can cross a bar both readings miss), so
    they are only marked provisional, never bounded this way.
  - Same-day contact, follow-up, talk before quote and Action items done
    are rates whose records can gain or lose a call. A lead, quote or item
    is unclear when any log of such a call (any leg of its session) is
    attached to it or has one of its phone numbers. The rate is then a
    range: from every unclear record judged and failed to every one judged
    and passed. The circle is judged on the rate shown. The readings
    disagree when one end meets the target and the other misses it, or when
    the records judged under every reading don't reach the minimum sample;
    the circle's hover then says another reading would give a different
    result. Those records are the clear ones plus the unclear ones every
    reading still judges: a lead whose same-day deadline has passed (reached or
    overdue either way, while at or before the deadline an unreached lead
    is still pending); every quote, for talk before quote; and a follow-up
    quote whose windows have all ended, at least one of them before the
    quote closed (or it is still open), counting windows that start after
    the close as not applicable. That last rule is cautious: a quote a
    certain email keeps judged, or one closed while a window was still
    open, isn't counted as judged under every reading even when it is. Talk after
    quote
    (not a score category) is only marked provisional. Drill-down rows,
    leaderboard figures and report columns are marked "*" or "Provisional".
    On a detail page and in a detail export, a note under each table with a
    marked rep or customer row says what the mark means, and no other table
    has one (the call list marks no call); on the Calls page a rep's note
    says "see above" only when the readings are named above.
    Every such note, and the circle's hover, names the same readings: one
    call logged twice or separate calls; a missed leg answered on another
    phone or not; whose missed call it was, when a call rang several people
    and nobody answered.
  - A call that comes out the same either way isn't flagged: e.g. a person's
    Stopped leg and their own answered leg (as copies, the Stopped log is a
    copy; as separate legs, it was answered elsewhere). This is checked by
    working out every mix for that call (more than 4 such groups in one call:
    treated as unclear).
  - A voicemail or missed call that exists only if the logs are separate
    legs is listed in the Action Center as "Check this call, then return it
    if needed", marked as possibly a second log, and counts neither way in
    Action items done. A real missed call's call back is credited once.
- **Call backs.** A missed or voicemail inbound call is returned by a later
  outbound call, or a call that connected, that is a separate call, on the
  records the call names or to its number. A log that may be part of the
  same call proves nothing: the same session id, or, where session ids
  can't tell, one starting in the same minute or while the call (or a log
  chained to it that way) was still going; a later start time alone doesn't
  make it separate. A call found by the number alone proves it only when the
  number tells a customer and the two calls don't name different customers.
  Numbers compare by their 10 digits however they are written; empty values,
  placeholders ("Unknown", all zeros) and short values match nothing, not
  even each other. When the proof is in doubt (possibly the same call, a
  number too common to tell a customer, or logged on another customer's
  record), the item stays open and says what to check. When two logs that
  could prove it (or, with only doubtful ones, two to check) start at the
  same moment, the one with the lower record id is named: a fixed pick, so
  the item doesn't change with the order records are read in, not a finding
  that it came first. A listed call-back
  item stands for another leg of the same call only when its log starts no
  earlier than that leg, carries the leg's number where it has a usable
  one, and names only records the leg names (a listed log with a number but
  no records stands only for a leg with no records). Otherwise that leg is
  listed too, as "Check this call, then return it if needed".
- **Numbers too common to tell a customer.** A number on more than 3
  customers' records (a switchboard, a builder's line, a test number) is
  skipped by phone matching (live rule). The dashboard now also refuses a
  call to such a number, found by the number alone, as proof of a call back.
  *Approved by management, 23 Dec 2026.*
- **Same customer.** Records are one customer when they share a record or
  Salesforce links them: a lead and what it converted into; an opportunity
  and its lead, contact or account (so two opportunities on one account are
  one customer).
- **Links between logs.** A log kept for a call takes the fullest set of
  links among its copies and the legs from the same customer number, but
  only when they agree (each set contains or is contained in the others).
  When they name different records (e.g. two leads), it keeps its own links
  and the call is counted under "Calls whose logs name different records" in
  Settings. A leg to the office line never lends its links.
- **Limits of the data.** Only the mapped outcome is stored, not
  RingCentral's word, so a Stopped leg whose answered leg isn't in the data
  (not synced yet, logged without a session id, or never logged in
  Salesforce) still counts as a missed call until that leg arrives. Two
  voicemails on two people's legs of one call both count: the data can't
  tell one shared voicemail from two. If a per-leg id (e.g. CALL_UNIQUE_ID)
  is shown to identify legs, copies could be told from separate legs; that
  needs evidence, a mapping and a database change, each approved first.
- Before 21 Dec 2026 the dashboard kept one log per session id (the
  better-linked, then the lower id), so an answered leg could be lost
  behind a teammate's Stopped leg, which then showed as a missed call.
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

The default board ranks salespeople on the scoreboard (points earned ÷
points counted; ties share a rank; change in percentage points from the
previous period). A board per scoring category ranks on that category's
figure. The older one-measure boards below are kept for measures the score
doesn't use.

Ten separate rankings, one measure each.
Percentages need *10* records and averages *3* deals to be ranked; others
are listed as "not enough data". Reps see only the leaderboards management
allows (*dollars sold, outbound calls, connected calls, talk time* by
default).

## Action Center checklist

The Action Center is a daily checklist. Since 17 December 2026 its own
records feed one score category, **Action items done** (section 4a), where
items proved by the data or explained and approved count as done. Every
other category comes only from the activity in Salesforce and RingCentral,
so checking a box, writing an explanation, a management approval and
Follow Up Later leave them exactly as they were. A missed deadline stays
missed.

- **One item per customer, action and milestone.** Contact a new lead
  (due by close of business the day it arrives); return a missed call;
  follow up on a quote, one item per window (within 2 business days, around
  day 7, around day 14), each appearing when its window opens; talk to the
  customer after a quote (when that data is marked verified); check in on a
  high-value quote gone quiet. Each item has a permanent key (for example
  `opp:<id>:follow_up:day7`), so it never appears twice, and one call or
  email can complete only one window (the same rule as the score). With
  one window enough to pass follow-up (the scoring rule), the checklist
  still lists each window: the score is unchanged.
- **Starts on 9 December 2026** (Settings → Rules, "Daily checklist starts
  from"; the maintainer's decision on 16 December 2026). Older work isn't
  loaded onto anyone's list.
- **Only open work from the last 30 days** (Settings → Rules, "Daily
  checklist shows open work from the last (days)"; the maintainer's
  decision on 17 December 2026, so nobody is overloaded). Work due more
  than 30 days ago is never added, and an open item comes off the list
  once it is older than that. Its history records "Taken off the list (too
  old)", and the review summary counts it under "Left undone" for that
  salesperson. A postponed item counts from the day it comes back, and a
  reopened one from the day management reopened it. Items waiting for
  management's review are never taken off.
- **Look-backs:** leads 30 days, quotes 60 days, missed calls 7 days (as
  before). Inside the 30-day window, an item already on someone's list
  stays until it is done, even after it passes the look-back.
- **One line per customer** (the maintainer's decision, 17 December 2026).
  A customer's open items (for example a quote follow-up and a check-in on
  the same quote, or follow-ups on two quotes) share one line under the
  customer's name, most pressing first, so no name is listed twice. Lines
  are per salesperson; callers that couldn't be matched to a customer keep
  a line each. One check-off covers the line: each item is still checked
  against the data on its own, whatever the data proves is Verified
  Complete, and one explanation covers the rest (each item then goes to
  review, with its own history). Follow Up Later moves the whole line to
  Scheduled. The counts on the tab and each section are lines (customers).
- **What each line says** (the maintainer's decision, 17 December 2026, to
  make lines less busy): the customer's name (it opens the record in
  Salesforce), one plain instruction per record, for example "Follow up on
  the $179,730 High Profile Barn quote" (a follow-up and a check-in on the
  same quote give one instruction), when it's due, and the last touch.
  The record label, Stage and per-item dates are no longer shown.
- **Last touch** (in place of "Could earn a point" and "Late: won't change
  the score"): the latest contact recorded with the customer on that
  line's records, with its date, e.g. "Last call · left a voicemail",
  "Last touch · Sequence email sent". If a quote went out after the last
  contact, it shows "Quote sent". When several contacts share the latest
  moment (e.g. calls logged by hand on a later day, which all count at the
  end of their day), the line shows the one with the highest record id: a
  fixed pick, so it doesn't change with the order records are read in. It
  doesn't mean that one came last, and its time is the same either way.
- **Email summaries** (the maintainer's decisions, 17 December 2026: show
  what was actually said, at no cost): when the last touch is a personal
  email (sent or received) or a logged call or conversation with notes, the
  line shows the sentence or two that carry its point, in the writer's own
  words, e.g. "Last email · Dec 3 (14 days ago): Pat wrote: “Can you hold
  the price until March? We'd also like delivery included.”" How it works:
  - The email's text (or the call's notes) is read from Salesforce,
    read-only, only for the lines being shown. Only the newest message is
    used: earlier messages quoted below "On … wrote:" or "From: … Sent:"
    are cut off, and very long messages are capped at 8,000 characters.
  - Left out: the greeting, sign-off, signature, "Sent from my iPhone",
    disclaimers and pleasantries ("Hope you're well", "Let me know if you
    have any questions"). If what's left is longer than 200 characters,
    the sentence with a question, price, size, date or order detail is
    kept, with the opening sentence when it fits; anything longer is cut
    with "…". Links show as "(link)".
  - Who wrote it: the salesperson's first name for a sent email; the
    customer's first name for a received one when the customer is a person
    ("The customer" for a company or an unknown name). Call notes are shown
    as written.
  - Nothing is sent to any outside service. Only the short excerpt is
    saved (table `activity_summaries`), not the whole email.
  - Each email is handled once, in the background, so the page never
    waits; until it's ready (usually on the next visit), the subject line
    is shown. An email with no text (only a greeting and signature, or an
    attachment) keeps showing its subject line. If reading fails, it is
    retried after an hour, up to 3 times.
  - Not summarized: sequence and mass emails, automated emails and
    RingCentral calls (their outcome, like "left a voicemail", is shown).
  - Optional and paid: with `ANTHROPIC_API_KEY` set in Vercel, Claude
    (Anthropic) rewrites each new one as one sentence instead, and the
    email's newest message is then sent to Anthropic. It is not set.
- **Order:** **Today's tasks** first (due today, plus anything postponed to
  today), then Overdue, then Coming up; a line goes where its most pressing
  item belongs. Today's tasks always shows, with "Nothing due today" when
  it's empty. A follow-up window that closes at midnight is today's work on
  its last day ("By the end of today"), and its dates show that last day.
- **First 50 lines per section.** Each section (and Scheduled) shows its
  first 50 lines, most pressing first, so the page stays quick when the
  whole team's work is listed. The section's count is still the full
  number, and "Show more" at the bottom adds 100 at a time. Nothing is
  dropped from anyone's list; the rest just waits further down.
- **Verified Complete.** The checkbox asks the data, using the same rules
  as the score: a first contact needs a logged outbound call, a personal
  email or a sequence; a follow-up needs qualifying follow-up dated inside
  that window (or after it, before the next window opens), phone only on a
  3-D quote or after a phone conversation; a returned call needs a later,
  separate outbound or connected call to the same customer or number
  (section 7, "Call backs"). Unrelated
  activity (another customer, an earlier date, the wrong kind) doesn't
  count. When it counts, the item is marked Verified Complete with the
  date, the salesperson and the evidence, and a link to the record. When
  the activity arrives with a sync, the item completes by itself, without a
  check-off ("Dashboard (automatic)").
- **Explained.** When the data can't prove it, the salesperson picks a
  reason and writes what happened (blank and one-word answers like
  "Done" are refused). The item leaves their list as **Manually Completed —
  Pending Review**, or **Pending Verification** for "Activity has not
  synchronized yet", and goes to the administrator's **Needs My Review**.
  If qualifying activity later arrives, it becomes **Verified Complete
  (after explanation)** and leaves the review list; the explanation stays
  in the history. An explanation can be undone for 10 minutes by the
  person who wrote it.
- **Review** (administrator only): Approve; Reopen (back on the
  salesperson's list, with an optional note); Request clarification (the
  question shows in the salesperson's Action Center; their answer returns
  it for review). Filters: salesperson, dates, action type, reason, status.
  The per-salesperson summary counts completions, how many were verified
  automatically or explained, pending, approved, reopened, postponed and
  left undone (taken off after 30 days);
  explanations are normal and aren't treated as misconduct.
- **Follow Up Later**: tomorrow, 3 days, 1 week, 2 weeks, 30 days or a
  chosen date (up to 90 days), with a reason. The customer's line moves to Scheduled
  and returns by itself on that day; the original due date is kept. The
  **third** postponement of the same item flags it for management (the
  maintainer's decision, 16 December 2026).
- **Who can do what.** Each salesperson signs in with a personal passcode
  and can check off and postpone only their own items. The administrator
  can act on anyone's and is the only one who can review. The shared team
  passcode can view but not change anything. Every change is stored in
  the dashboard's own database with who did it and when; the history can't
  be edited or deleted. Salesforce is never changed.
- **Resting on unverified data:** items in a category management hasn't
  verified in Settings are kept off salespeople's lists (shown to the
  administrator in a collapsed section), as before.
