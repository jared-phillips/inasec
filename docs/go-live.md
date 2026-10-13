# Tradetap: what's built and how to switch it on

Last updated 10 Oct 2026.

## Built

### Airtable base: `Tradetap` (appk7kjF6OfE7b6vs), in the Voltt workspace
https://airtable.com/appk7kjF6OfE7b6vs

| Table | What it holds | Calculated fields |
|---|---|---|
| Tradies | Every application field, verification results, onboarding call, status, online, Google rating | `jobs_done`, `tradetap_rating`, `late_count`, `licence_expiring_soon` |
| Jobs | Every request, status, price, timings, rating, payout status | `late` (arrived 10+ min after own ETA), `tradetap_share` (30%), `tradie_payout` ($0 if late), `confirm_overdue` (20+ business days) |
| Offers | One row per tradie offer, with the licence number at offer time | |
| Waitlist | Requests from outside the zone | |

### Make: folder `Tradetap` (team 1893600). All 14 scenarios are inactive.

| ID | Scenario | Trigger | Webhook URL |
|---|---|---|---|
| 7872861 | TT, Tradie Onboarding | webhook | https://hook.eu1.make.com/kv0d5qk37hfkfenl7yy6fot3notnoi6a |
| 7872862 | TT, Onboarding Call Booked | webhook (swap for Calendly "Watch events" later) | https://hook.eu1.make.com/mk89cwf3txv5k20isb9fcpdyxwe7fd2b |
| 7872864 | TT, Job Intake + Broadcast | webhook | https://hook.eu1.make.com/yra23dtebxsv5g8rg8ev6ftj8mf4u5xb |
| 7872866 | TT, Offer Received | webhook | https://hook.eu1.make.com/03srh2tjscmnlep7ages38xhvytaijz9 |
| 7872872 | TT, Job Status Alerts | webhook | https://hook.eu1.make.com/yklamp9v3tdvwmmxk0v6x6bho94vtibm |
| 7872874 | TT, Release Payout | webhook | https://hook.eu1.make.com/gkrpawz2rgyfp75fazzxupuss3m8hvgw |
| 7872863 | TT, Waitlist | webhook | https://hook.eu1.make.com/rku5qkknqw27lry3ke77jpwcqxu9sv1t |
| 7872888 | TT, Tradie Online Toggle | webhook | https://hook.eu1.make.com/fj5q8yqvh0dvvxja4dsg1v56d526ue79 |
| 7872876 | TT, No Offers | every 15 min | |
| 7872877 | TT, Confirmation Chaser | daily 9:00am | |
| 7872878 | TT, Onboarding Not Booked | daily 9:15am | |
| 7872880 | TT, Licence Recheck | 1st of each month, 8:00am | |
| 7872881 | TT, Storm Watch | every 3 hours | |
| 7872882 | TT, Google Ratings Sync | daily 3:00am | |

The URLs are already in `assets/js/config.js → liveEndpoints`. Set `live: true` to start sending.

### Code
Site, customer app, tradie app, and the `api/verify-tradie.js` function (ABN + NSW licence lookup).

### Added 13 Oct 2026: pricing and privacy controls
- The total price is shown first everywhere: offer cards, pay screen, book button, homepage and terms. Recommended cancellation policy is wired in (`config.cancellation`, `TT_cancelTerms`).
- Tradie documents go to private storage, not Airtable. Setup steps are in `docs/compliance/id-handling.md`.
- New Airtable fields:
  - Tradies: `docs_ref`, `docs_received`, `id_check`, `id_checked_at`, `id_checked_by`, `id_deleted_at`, `id_check_note`, `privacy_flag`, `Check ID`. Old attachment fields are renamed LEGACY.
  - Jobs: `cancel_fee`, `cancel_reason`.
- New Make scenario 7931282 **TT | Privacy Monitor**, weekly on Monday 08:30. Tradie Onboarding now saves `docs_ref` instead of files. Job Status Alerts now saves the cancel fee.
- Controls register: `docs/compliance/README.md`. Automated checks run on every push via `.github/workflows/compliance.yml`.

## Not built yet

| Gap | Why it matters | Fix |
|---|---|---|
| **Make's Airtable connection is broken** | Make can't verify "My Airtable OAuth connection" (shows expired 17 Aug). No Airtable step will run. | Make → Connections → reauthorise, and include the new Tradetap base. Then open each scenario once and check the Airtable modules show the right fields. |
| **Verify function not deployed** | Onboarding and Licence Recheck call it | Deploy `api/` to Vercel with `ABR_GUID`, `NSW_API_KEY`, `NSW_API_SECRET`. Replace `REPLACE-WITH-VERCEL-APP` in both scenarios. |
| **Push alerts** | Every customer and tradie alert uses OneSignal | Create a OneSignal web app and add its SDK to both apps (set the external ID to the job ID for customers and the Airtable record ID for tradies). Replace `REPLACE_ONESIGNAL_APP_ID` / `REPLACE_ONESIGNAL_REST_KEY`. |
| **Tradie sign-in** | The tradie app sends `tradie_id: "t1"`. Live, it must be the tradie's Airtable record ID. | Magic-link sign-in (e.g. Memberstack, Outseta or Supabase Auth) that returns the record ID. |
| **File uploads** | The form sends file names, not files (licence, insurance, ID) | Upload to Uploadcare or Cloudinary first, then send the URLs to Airtable attachment fields. |
| **Payments** | No card hold or payouts | Stripe PaymentIntent with manual capture, plus Connect Express. Needs the entity registered. Release Payout emails you the amount until then. Cancellation needs a server endpoint that re-runs `TT_cancelTerms` and captures only the fee from the hold (control C2). |
| **Live reads in the apps** | The apps still use the simulation | Replace the `LIVE` functions in `app/lib/api.js` with polling of an Airtable read (via a small Vercel function, so the Airtable token stays private). |
| **Distance matching** | Broadcast matches trade only, not radius | Add suburb lat/long to Jobs and Tradies, and filter by distance in the Broadcast search. |
| **Sender address** | Emails go from hello@voltt.com.au (the only connected mailbox) | Set up a Tradetap mailbox and swap the email connection in each scenario. Admin alerts go to jared94phillips@gmail.com. |
| **Calendly** | Placeholder in emails and on the apply page | Add the link to `config.js → calendly.url` and replace `REPLACE_WITH_CALENDLY_LINK` in two scenarios. |
| **Storm Watch dedupe** | Will push every 3 hours while a warning is current | Store the last warning ID in a Make data store and only push on new ones. Check the BOM feed ID. |

## Make operations budget (5,000 a month on the current plan)

Scheduled scenarios use about 3,300 operations a month before any jobs: No Offers ~2,900 and Storm Watch ~240. Each job uses roughly 15 to 25 operations across intake, offers, status changes and payout. On the current plan that leaves room for about 70 to 100 jobs a month. P&L Year 1 is 30 to 80 jobs a month, so it fits at launch, but upgrade the plan or move No Offers to a Vercel cron before Year 2 volumes.

## Switch-on order

1. Reauthorise Airtable in Make.
2. Deploy `api/verify-tradie.js` and paste its URL into the two scenarios.
3. Turn on Tradie Onboarding, Onboarding Call Booked, Onboarding Not Booked and Waitlist. These run without payments or push, so you can start recruiting tradies.
4. Set `live: true` in `config.js` and redeploy the site.
5. After OneSignal, sign-in and Stripe: turn on the job scenarios (Intake, Offer, Status, Release Payout, No Offers, Confirmation Chaser, Online Toggle), then Storm Watch, Licence Recheck and Google Ratings.
