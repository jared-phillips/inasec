# Automation map (MVP)

The MVP runs on **Airtable + Make + Stripe + one Vercel function**: the same stack as Voltt. No live GPS and no SMS. Customers get in-app alerts (web push), and tradies tap status buttons.

## Rules these automations enforce

| Rule | Value | Where it's set |
|---|---|---|
| Offers shown to the customer | Up to 3, ranked by arrival time, then Google rating, then Tradetap rating | `config.js → rules.maxOffers` |
| Tradie response window | 2 minutes | `rules.offerWindowSec` |
| No offers | After 10 minutes: tell the customer, release the card hold | `rules.noTradieMin` |
| Call-out bands | Under 30 min $190, 30-60 min $150, 1-3 hrs $135, later today $120 | `callOutTiers` |
| Tradetap share of call-out | 30% (TBC). Tradie gets 70% | `fees.platformShare` |
| Booking fee | $6.99, customer pays, Tradetap keeps | `fees.booking` |
| Late arrival | More than 10 min after the tradie's own ETA: tradie forfeits the call-out payout | `rules.lateGraceMin` |
| Payout | 1 to 3 business days after the customer confirms the job is done | `rules.payoutDays` |
| Customer confirmation | Required within 20 business days, or the account may be closed | `rules.confirmDays` |
| Hours and zone | 7am to 10pm, Eastern Suburbs postcodes | `hours`, `zonePostcodes` |

## Events the site and apps send

Webhook URLs go in `assets/js/config.js → endpoints`. When a URL is empty, the page runs in demo mode and logs the payload to the console.

| Event | Sent by | When |
|---|---|---|
| `jobRequest` | Customer app | Customer taps **Get offers** |
| `offer` | Tradie app | Tradie sends an offer `{job_id, tradie_id, eta_min, call_out, licence_number}` or withdraws it |
| `jobStatus` | Both apps | `booked`, `on_way`, `close_by`, `arrived`, `completed`, `handed_back`, `cancelled`, `disputed` |
| `jobConfirm` | Customer app | Customer taps **Yes, the job is done** `{job_id, rating, review}` |
| `tradieApply` | `apply.html` | Application submitted |
| `waitlist` | Customer app | Address outside the zone |
| `verifyTradie` | `apply.html`, Make | Calls `api/verify-tradie.js` (ABN + licence) |

## Make scenarios

| Scenario | Clone from (Voltt) | Trigger | Steps |
|---|---|---|---|
| **TT, Tradie Onboarding** | 6088103 Installer Accreditation | Webhook `tradieApply` | HTTP POST to `/api/verify-tradie` → create the Airtable Tradie (all form fields plus `abn_status`, `licence_status`, `verified`, `needs_review`) → admin alert if `needs_review`. The applicant books their call on the Calendly embed shown straight after submitting |
| **TT, Onboarding Call Booked** | new | Calendly module "Watch Events" (invitee created) | Find the Tradie by email → set `onboarding_call` and `onboarding_rep` → Gmail the rep the application summary and reference numbers |
| **TT, Onboarding Not Booked** | new | Scheduled daily: Tradies `applied` for 48 hrs with no `onboarding_call` | Email the tradie the Calendly link again. After 7 days, alert the rep to call them |
| **TT, Licence Recheck** | new | Scheduled monthly + on every `offer` | For each active tradie (or the offering tradie), call `/api/verify-tradie`. If the licence is not current, set `status = suspended` and remove them from broadcasts |
| **TT, Job Intake + Broadcast** | 6088102 Homeowner Lead Intake | Webhook `jobRequest` | Create the Airtable Job → search online Tradies whose trades include the job trade and whose radius covers the postcode → web push each one an offer (2-min expiry) |
| **TT, Offer Received** | 6088106 Trigger Lead Matching | Webhook `offer` | Reject if the tier is invalid or the window has closed → create an Offer row (with licence number) → if fewer than 3 offers, push the customer "New offer" |
| **TT, No Offers** | new | Scheduled every minute: Jobs in `offers` older than 10 min with 0 offers | Set `no_offers` → push the customer → release the Stripe hold |
| **TT, Job Status Alerts** | 6088104 Match Notifications | Webhook `jobStatus` | Update the Job → router on status → web push the customer. On `arrived`: capture the Stripe payment and compare `arrived_at` with `arrive_by + 10 min` to set `late`. On `handed_back`: re-open the job's other offers to the customer |
| **TT, Release Payout** | new | Webhook `jobConfirm` | Create a Stripe Connect transfer to the tradie: call-out × 70%, or $0 if `late` → set `payout_due` = +1 to 3 business days → write the Tradetap rating |
| **TT, Confirmation Chaser** | 6239198–6239251 outreach cadence | Scheduled daily: Jobs `completed` and not confirmed | Push reminders at days 1, 3 and 10. At 20 business days, flag the customer account for closure (manual check first) |
| **TT, Storm Watch** | new | Scheduled hourly | Read the BOM NSW warnings feed. If a severe thunderstorm or flood warning covers Sydney, push all tradies "Storm warning, expect more jobs" and add a surge note to the customer app. BOM feed: `http://www.bom.gov.au/fwo/IDZ00054.warnings_nsw.xml` (confirm the ID before building) |
| **TT, Google Ratings Sync** | new | Scheduled daily | For each tradie with a `google_place_id`, call the Google Places API (place details: `rating`, `user_ratings_total`) and update Airtable |
| **TT, Waitlist** | new | Webhook `waitlist` | Airtable Waitlist row (same shape as Voltt's) |

## Licence and ABN lookup (`api/verify-tradie.js`)

- **ABN:** Australian Business Register JSON service. Free, needs a GUID from abr.business.gov.au.
- **Licence:** NSW Fair Trading Trades Register via api.nsw.gov.au ("Trades API"). Get an OAuth token with key and secret, then call `tradesregister/v1/verify?licenceNumber=`. The trial is capped at 5 calls a minute, so register the app before launch.
- The function returns `verified` and `needs_review`. Anything not clean goes to the 15-minute onboarding call, not an automatic rejection.
- Response field names for the NSW API aren't published on the product page. The code reads them defensively and returns `raw`, so check the shape on the first live call and tighten it.

## Still to decide

- **Cancellation fee:** whether to charge, how much, and when it applies. Undecided, so the app currently says nothing about it.
- **Late arrivals:** whether the customer gets anything back when a tradie is more than 10 minutes late, or only the tradie loses the payout.
- **Tradetap share:** 30% vs 33% of the call-out.
