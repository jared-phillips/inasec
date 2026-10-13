# Tradetap: emergency tradies, fast

A homeowner with an emergency gets up to 3 offers from licensed tradies nearby, compares arrival time, call-out price and ratings (Tradetap and Google), books one, and follows along until the job's done. Tradies go online when they have a gap and send offers with their own arrival time.

Plain HTML/CSS/JS, no build step. The marketing pages go into Webflow, and `app/` and `api/` go on Vercel.

## How the MVP works (journey board decisions, 10 Oct 2026)

- **Trades:** plumber, electrician, locksmith, glazier, roofer, flood and water extraction. One zone (Eastern Suburbs), 7am to 10pm.
- **Offers:** the job is broadcast to tradies in range. Each has 2 minutes to send an offer with their arrival time. The customer sees up to 3 offers, ranked by arrival time, then rating.
- **Pricing:** the call-out is tiered by arrival time: under 30 min $190, under 1 hr $150, under 2 hrs $120. A $6.99 booking fee is added. Tradetap keeps 30% of the call-out (TBC). Repair work is agreed and paid directly between the customer and the tradie; Tradetap isn't involved.
- **Accountability:** the tradie's licence number is attached to every offer. Arriving more than 10 minutes late forfeits the call-out payout.
- **Tracking:** a status timeline (accepted, on their way, close by, arrived, completed) with in-app alerts. No GPS map and no SMS in the MVP.
- **Completion:** the customer confirms the job is done, which releases the payout (1 to 3 business days). If they don't confirm within 20 business days, the account may be closed.
- **Hand-back:** if a tradie can't make it, the customer chooses another offer or cancels.
- **Tradie onboarding:** a 4-step application (business, trades and area, licence and insurance, references and agreements). ABN and NSW licence are checked automatically on submit, then the tradie books a 15-minute call with your sales rep on an embedded Calendly calendar. No police check. Free for 12 months, then $99/month.
- **Storms:** tradies get alerted when the Bureau of Meteorology (BOM) issues storm warnings, and can set the days they usually work.

## Status

The Airtable base and 14 Make scenarios are built (inactive). See `docs/go-live.md` for IDs, what's still missing and the switch-on order.

## Files

```
index.html, tradies.html, apply.html   Marketing pages
terms.html, tradie-terms.html,          Customer terms, tradie agreement, privacy policy
  privacy.html                         (DRAFTS for legal review: remove banners once signed off)
assets/js/config.js                    Prices, tiers, rules, trades, zone, webhook URLs (edit here)
assets/js/site.js                      Booking form, pricing table, apply form + live ABN/licence check
app/index.html + app.js                Customer app: problem, details, offers, book, timeline, confirm
app/pro.html + pro.js                  Tradie app: online, storm alert, offer with ETA, status buttons, payout
app/lib/status.js                      Status keys, timeline and alert text (shared)
app/lib/api.js                         Data layer. Simulated today; swap in Make/Airtable calls (marked LIVE)
api/verify-tradie.js                   Vercel function: ABR ABN lookup + NSW Trades Register licence check
api/upload-url.js                      Vercel: one-time signed upload into private document storage (Sydney)
api/admin/docs.js + admin/index.html   ID check screen: 5-minute view links, Passed/Failed deletes the ID
api/cron/purge-ids.js                  Daily: deletes any ID older than 30 days
tests/compliance.test.js               Price display, cancellation and privacy checks (node --test tests/*.test.js)
tools/build_pages.py                   Rebuilds pages from _src/ (run after editing _src)
docs/compliance/                       Control register, ID procedure, retention, breach plan, evidence log
docs/legal/unfair-contract-terms-review.md  Clause-by-clause UCT review, decisions, lawyer questions
docs/go-live.md                        What's built (Airtable, Make IDs, webhooks), gaps, switch-on order
docs/automation-map.md                 Every Make scenario, with the rules it enforces
docs/airtable-model.md                 Airtable tables and fields for the MVP
docs/data-model.sql                    Postgres schema for later (when live tracking arrives)
docs/journeys.html                     Journey board (decisions live on the published version)
docs/webflow-import.md                 Moving the marketing pages into Webflow
```

## Try it

Open `index.html`, or run `npx serve .` from this folder.

Shortcuts in the customer app: `app/index.html#plumber`, `#demo-offers`, `#demo-track`, `#demo-close`, `#demo-confirm`, `#demo-handback`, `#demo-none`. The tradie app has `app/pro.html#offer`.

## Go-live order

1. Paste your sales rep's Calendly event link into `config.js → calendly.url`, and add "Business name" and "Mobile" as invitee questions so they prefill.
1. Register for the ABR GUID and the NSW Trades API, then deploy `api/verify-tradie.js` on Vercel with the env vars listed in the file.
2. Build the Airtable base from `docs/airtable-model.md`.
3. Build the Make scenarios in `docs/automation-map.md`, then paste the webhook URLs into `config.js`. Set `verifyTradie` to the full Vercel URL once the pages live on Webflow.
4. Stripe: PaymentIntent with manual capture on booking, captured on arrival; Connect Express for payouts.
5. Web push: add a service worker and VAPID keys (OneSignal is the no-code option).
6. Replace the `LIVE`-marked functions in `app/lib/api.js`.

## Still to decide

- Cancellation fee: amount and when it applies.
- Whether customers get anything back when a tradie is late.
- Tradetap share: 30% or 33%.
