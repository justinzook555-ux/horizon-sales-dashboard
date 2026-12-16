# Data validation and benchmark reconciliation

The dashboard is only as right as the Salesforce field mapping and the
business rules behind it. Do the checks below with real data before anyone
relies on the numbers, and record the outcome in Settings (tick *Verified*
on the mapping, *confirmed* on rules, and add benchmarks as *verified* only
once they reconcile).

## 1. Before trusting any number

1. Every required section of **Settings → Connections & data → Salesforce
   field mapping** is verified against the **Scan Salesforce setup** report.
2. The nightly **reconciliation** shows no missing records and no business
   days without call data (Settings → Connections & data → Data
   completeness).
3. "Calls with no recognised outcome" is near zero. If it isn't, the call
   outcome mapping is incomplete, and connected-call, engagement and
   talk-before-quote measures are understated or N/A.
4. "Leads / opportunities with no product line" is low, or management
   accepts that product line filters fall back to each rep's assigned lines.

## 2. Spot checks (about an hour)

Pick one rep and one recent full month.

| Check | How |
|---|---|
| Leads | Dashboard → Speed to First Contact → Details lists every lead with its first contact time. Compare 10 against Salesforce (lead created date, first call, email, or when its Sequence History lines were created). |
| Quotes | Quote Win Rate → Details lists each quoted opportunity once, with revisions grouped. Compare 10 against Salesforce: right opportunity, first-sent date, outcome, and "Quote versions sent" = the PDFs in the opportunity's Files up to the sale. |
| Follow-up | Follow-Up Compliance → Details shows each window as completed / missed / in progress / not applicable. Check 5 quotes by hand against their activity history. |
| Calls | Calls and Talk Time → compare one week's outbound and inbound counts with RingCentral's own call report for the same rep and week. Differences of a few calls usually mean duplicates removed or internal calls excluded. |
| Sales | Dollars Sold → Details lists each deal. Compare the month's total with QuickBooks (or, while provisional, with a Salesforce closed-won report). |

## 3. Reconciling the David Miller and Denise Chesnet benchmarks

The brief gives historical figures for David and Denise. They are loaded as
**unverified** benchmarks (Settings → Goals → *Load reference figures*) and
must not be marked *verified* until the dashboard reproduces them, or the
difference is explained.

For each figure, set the dashboard to the **same date range** the original
figure covered (ask whoever produced it), open the measure's Details page
for each rep, and compare.

| Brief figure | Dashboard measure to compare | Things that commonly explain a difference |
|---|---|---|
| Win rate: David 7.0%, Denise 13.6%, combined 10.3% | Quote Win Rate (count), mature cohort, same quote-sent dates | Original may count every quote revision (lower rate), use quote *created* rather than *sent* dates, include immature quotes, or use dollars. The dashboard shows count and dollar rates and how many revisions were grouped. |
| Denise barn-only 5.3% | Quote Win Rate (count), product line = Barns, Denise | Needs a product line on the opportunity. 13.6% vs 5.3% suggests different populations (all lines vs barns) or methods; confirm which is "overall". |
| Follow-up (calls): David 12.8%, Denise 19.8%, avg 16.3% | "Historical measure: outbound call within 14 days" | Only computable for quotes sent on or after September 16, 2026 (no call data before). Not the same as milestone compliance. |
| Engagement (calls only): David 14.6%, Denise 22.6%, avg 18.6% | "Historical measure: any logged call within 14 days" | Same call-data limit. The dashboard's talk-after-quote measure is stricter (connected calls over 60 seconds, email replies, conversations). |
| $415,000 per month, $51,049 average deal | Dollars Sold, monthly; Average deal size | Whether $415,000 is per rep or for both together (see question 1 below); Salesforce vs QuickBooks; deposits counted as separate deals; tax and delivery included or not. |
| Calls per rep per week: 27 outbound, 11.5 connected over 60s, 14 inbound, 105 min talk, 40% missed/voicemail | Calls and Talk Time | Whether internal calls and duplicates were removed; whether "connected" was defined by outcome or duration. |

When a figure reconciles, add it again in Settings → Goals as a
**verified** benchmark (keep the source and date range in the notes) and end
the unverified one. If it can't be reconciled, note why in the record's
notes; don't adjust the dashboard's rules to force a match without a
management decision.

## 4. Open business questions

Each has a developer default so the dashboard works today. All are visible
and editable in Settings → Business rules (marked *developer default* /
*unconfirmed*) or the field mapping, and none should be treated as decided.

1. **Is $415,000/month per rep or for David and Denise combined?** Default:
   per rep (each of them gets a provisional $415,000 monthly target; the
   company-level figure is a benchmark only). Other reps have no sales
   target until management sets one.
2. **Combined 10.3% win rate as a company target.** If loaded, it applies to
   every rep without their own or a product-line target, including Kennels,
   Greenhouses and Coops. Default: loaded as *provisional*. Management may
   prefer product-line targets instead.
3. **Business hours and holidays.** Default: Mon–Fri 8:00–17:00 Eastern and
   a standard US holiday list.
4. **Follow-up windows.** "Around day 7" = days 5–9 and "around day 14" =
   days 12–16 (calendar days) are developer choices; "within two business
   days" ends at close of business on day 2.
5. **What counts as follow-up.** Default: outbound calls (any outcome),
   emails (automated ones such as sequences included, and the sent or
   scheduled messages in a lead's Sequence History; being put on a sequence
   also counts as first contact since 16 December 2026) and logged in-person
   conversations count; connected inbound calls don't. Decided (December
   2026): 3-D builder quotes, and quotes whose customer has had a phone
   conversation, need a phone call; emails don't count for them. Check a few
   3-D quotes in Salesforce against the "Phone call needed" column.
6. **Talk after quote call length.** Decided 16 December 2026: a connected
   call must be longer than 60 seconds, the same as talk before quote.
   Customer email replies count as well.
7. **Credit for contact by someone other than the owner.** Default: counts.
   Also undecided: how reassigned leads and quotes are credited (today:
   to the current owner).
8. **Quote win-rate maturity.** Default: 90 days. Should match the typical
   time from quote to decision.
9. **Quote value for dollar win rate.** Default: the latest revision.
10. **Dollars sold.** Sales tax excluded by default. Undecided: delivery
    charges, and how refunds after a sale are attributed.
11. **QuickBooks rep and deal identification.** No default: must be set
    with the bookkeeper.
12. **Call outcome in Salesforce.** No default: which field and values
    RingCentral writes for connected / voicemail / missed.
13. **Product line field.** No default for leads or opportunities.
14. **Action Center thresholds.** High-value quote $50,000, stale after 7
    days, look-backs 30/60/7 days, and the lead statuses to ignore.
15. **Leaderboards reps may see.** Default: volume boards only (dollars
    sold, outbound, connected, talk time).
16. **Status band and sample sizes.** Amber within 10% of target; at least
    10 records for a percentage and 3 deals for an average.
