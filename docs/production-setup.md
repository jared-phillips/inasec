# Going live: production setup

*Written 22 October 2026 with the production build of both apps.*

The apps are built and tested. What's left is creating the accounts and keys, which only you can do. Do the steps in order. Use Stripe **test mode** for everything until step 9.

## How it fits together

```
Customer app (app/index.html)  ─┐
Tradie app   (app/pro.html)    ─┼─>  Vercel: api/v1.js  ──>  Neon Postgres (source of truth)
Marketing pages                ─┘         │   │   │
                                          │   │   └─> Stripe (card holds, quote payments, payouts to tradies)
                                          │   └─────> Google Identity Platform (SMS sign-in)
                                          └─────────> Web push (job alerts)
Ops Google Sheet  ── every 15 min ──> /api/v1/ops/tick    (closes stale requests, releases due payouts, storm check)
                  <── then ───────── /api/v1/ops/export   (rows + alerts emailed to ops@)
                  ── your edits ────> /api/v1/ops/action   (approve/suspend tradies, hold/release payouts, refunds, notes)
```

You run the business from the **InaSec Ops** sheet. You shouldn't need to open Neon, Vercel or Stripe day to day.

## Monthly cost at pilot scale

| Service | Plan | Cost |
|---|---|---|
| Vercel | **Pro** (Hobby doesn't allow commercial use) | US$20 |
| Neon Postgres | Free (1 GB, never pauses) | $0 |
| Google Identity Platform | First 10 SMS a day free, then $0.02 per SMS (AU) | ~$5 |
| Stripe | 1.75% + 30c per domestic card, no monthly fee. Connect Express payouts | per transaction |
| Vercel Blob (tradie documents) | 1 GB free | $0 |
| Google Workspace | Already paid | $0 |

## 1. Install and test locally (5 minutes)

```
cd tradetap-web
npm install
npm test        # 33 tests: prices, cancellation, privacy, API, sheet sync and an app click-through
```

## 2. Database: Neon through Vercel (10 minutes)

1. Vercel > your project > **Storage** > Create > **Neon** (Marketplace). Region: **Sydney (ap-southeast-2)**.
2. That adds `DATABASE_URL` to the project's environment variables automatically.
3. Neon console > SQL editor > paste `db/schema.sql` > Run. (Or `DATABASE_URL=... npm run db:migrate` from your laptop.)

## 3. SMS sign-in (10 minutes)

Sign-in runs on our own database (`api/_lib/auth.js`): we text a 6-digit code, check it, and issue a
session token we sign ourselves. The only outside service is the company that sends the text.

1. Sign up at **clicksend.com**. Account > **API Credentials**: copy the API username and API key.
2. Top up with credit. It is prepaid, so it stops when the credit runs out — that is the spending cap.
3. Optional: Numbers > **Sender IDs** to register `InaSec` (11 characters max) so texts come from the
   name rather than a number. Without it ClickSend sends from a shared number, which works fine.
4. Generate the signing secret for session tokens and keep it somewhere safe:

   ```
   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   ```

5. Put `SMS_USER`, `SMS_KEY` and `AUTH_SECRET` into Vercel (step 6).

**Changing provider** is an env var change, not a code change. `api/_lib/sms.js` also speaks Twilio
(`SMS_PROVIDER=twilio`, plus `SMS_FROM`) and Cellcast (`SMS_PROVIDER=cellcast`). Cellcast is cheaper per
message; confirm its API shape against their docs before switching.

**What stops SMS abuse:** Australian mobiles only, 3 codes an hour per number, 10 an hour per IP,
30 seconds between sends, codes stored hashed and dead after 10 minutes or 5 wrong guesses, and prepaid
credit as the hard stop.

**Testing without real texts:** leave `SMS_USER` and `SMS_KEY` unset. `POST /api/v1/auth/start` then
returns the code in its response instead of texting it, and the sign-in sheet fills it in for you.

## 4. Payments: Stripe Connect (30 minutes, plus Stripe's review)

1. dashboard.stripe.com > create the InaSec account (Australia). Until the Pty Ltd is registered, Stripe accepts a sole trader, but switch to the company before taking real money.
2. **Connect** > Get started > **Platform or marketplace** > account type **Express**. Platform profile: you collect payments and pay out sellers ("separate charges and transfers").
3. Connect > Settings > Branding: logo, colour `#174BFF`, name InaSec.
4. Developers > API keys: copy the **publishable** and **secret** keys (test mode first).
5. Developers > Webhooks > add **two** endpoints, both to `https://inasec.com.au/api/stripe-webhook`:
   - Events on **your account**: `payment_intent.amount_capturable_updated`, `payment_intent.succeeded`, `charge.dispute.created`.
   - Events on **connected accounts**: `account.updated`.
   Copy both signing secrets and put them in `STRIPE_WEBHOOK_SECRET` separated by a comma.
6. Settings > Payment methods: turn on Cards, Apple Pay and Google Pay. Register the domain for Apple Pay.
7. If Stripe rejects tradie accounts that only ask for `transfers`, add `card_payments` to `capabilities` in `api/_lib/tradie.js` (`stripeOnboard`). Australian Express accounts normally accept transfers only.

## 5. Push notifications (2 minutes)

```
npm run vapid
```
Copy the public and private keys into Vercel (step 6). On iPhone, tradies must **Add to Home Screen** for alerts to work. The app reminds them.

## 6. Vercel environment variables

Vercel > Project > Settings > Environment Variables (Production and Preview):

| Name | Value |
|---|---|
| `DATABASE_URL` | added by the Neon integration |
| `AUTH_SECRET` | from step 3. 32+ random characters. Changing it signs everyone out |
| `SMS_USER` | ClickSend API username |
| `SMS_KEY` | ClickSend API key |
| `SMS_PROVIDER` | optional, defaults to `clicksend` |
| `SMS_FROM` | optional sender ID, 11 characters max (required for Twilio) |
| `STRIPE_SECRET_KEY` | `sk_test_...` then `sk_live_...` |
| `STRIPE_PUBLISHABLE_KEY` | `pk_test_...` then `pk_live_...` |
| `STRIPE_WEBHOOK_SECRET` | `whsec_...,whsec_...` (both endpoints) |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | from step 5 |
| `VAPID_SUBJECT` | `mailto:ops@inasec.com.au` |
| `APP_URL` | `https://inasec.com.au` |
| `OPS_SHARED_SECRET` | 40+ random characters. The **same** value goes in Apps Script (step 7) |
| `BLOB_READ_WRITE_TOKEN`, `BLOB_STORE_ID` | added automatically when the **wizzrepairs-docs** Blob store is connected to the project (Storage > Create > Blob > **Private**, region **Sydney**, then Connect to Project with the read-write token box ticked). Tradie documents live there. Each upload link is signed for one path, one content type and a 10 MB cap, so the browser can't write anywhere else or exceed the limit. |
| `ABR_GUID`, `NSW_API_KEY`, `NSW_API_SECRET` | ABN and licence checks. Without them, every application is marked "needs review" |
| `ADMIN_TOKEN`, `CRON_SECRET` | ID check screen and the daily ID purge (unchanged) |

Then deploy (`git push` triggers it).

## 7. Ops sheet sync (10 minutes)

1. Open **InaSec Ops** > Extensions > Apps Script. Replace everything in `Code.gs` with `ops/apps-script/Code.gs` from the repo. Save.
2. Project settings > Script properties: make sure `OPS_SHARED_SECRET` matches Vercel exactly.
3. Back in the sheet: InaSec menu > **1. Set up or repair the sheet**. This adds the new columns (postcodes, payouts_enabled, quote_total, ops_action...) and the **Quotes**, **Payments** and **Payouts** tabs. Nothing you've typed is lost.
4. Config tab: set `app_api_url` to `https://inasec.com.au/api/v1`.
5. InaSec menu > **3. Install automations** (adds the 1-minute sync and the edit trigger). Approve the permissions prompt.
6. InaSec menu > **Sync from the app now**. The Log tab shows any error.

How you work from the sheet:

| To do this | Do this in the sheet |
|---|---|
| Approve a tradie after their call | Tradies > `status` > **active** (starts their 12 free months) |
| Pause or remove a tradie | Tradies > `status` > **suspended** or **left** (takes them offline straight away) |
| Show a tradie's Google rating | Tradies > `google_rating` and `google_count` |
| Hold a payout while you look into something | Jobs > `ops_action` > **hold_payout** |
| Release a held payout | Jobs > `ops_action` > **release_payout** |
| Cancel a job and refund the customer in full | Jobs > `ops_action` > **cancel_and_refund** (asks you to confirm) |
| Leave a note | `notes` on Tradies or Jobs |

Everything else in those tabs is overwritten by the app every 15 minutes, so change it in the app rather than the sheet. If an edit can't reach the app, the cell goes back to what it was and gets a note saying why.

Ops gets an email (to ops@) for: new applications, documents uploaded, a job with **no tradie online** (call the customer), no offers, a hand-back, a tradie who can't get in, a customer problem, a failed payout and a bank dispute.

## 8. Test the whole thing in Stripe test mode

1. In `assets/js/config.js` set `tradieLive: true` and `customerLive: true` on a branch, and push it. Vercel builds every branch to its own **Preview** URL (not production), which is your staging site. Give Preview its own environment variables (Stripe **test** keys, its own Neon database, a Stripe test-mode webhook pointing at the preview address). Previews are behind a Vercel login by default; relax that for your test phones. SMS codes still cost real credit on Preview.
2. Tradie: open `/app/pro.html` on your phone, sign in with a test number, apply, upload anything.
3. Sheet: set the tradie to **active**. Tradie: Set up payouts (Stripe test onboarding: use the test data Stripe suggests).
4. Tradie: go online. Customer (another phone or browser): `/app/`, book, pay with card `4242 4242 4242 4242`.
5. Run the job through: offer, book, on my way, arrived, quote (approve with `4000 0027 6000 3184` to see 3-D Secure), complete, confirm.
6. Check: Stripe shows the hold, the capture, the quote charge and two transfers. The sheet shows every row within a minute.

## 9. Go live

1. Swap the Stripe keys and webhook secret for live ones in Vercel. Re-create the webhook in live mode.
2. Check ClickSend has credit and `SMS_USER`/`SMS_KEY` are set in Production, not just Preview.
3. Open in two steps, tradies first (supply before demand):
   - **Tradie launch:** merge to `main` with `tradieLive: true` and `customerLive: false`. Tradies can apply, upload documents, get approved and set up payouts for real. Customers still see the demo and the preview banner, and the server refuses to create or book jobs (`not_open`), so nobody can pay for a tradie who isn't there yet. Needs the live Stripe keys (Connect onboarding of real bank accounts) and the document bucket above.
   - **Customer launch:** once there are tradies online in each postcode, set `customerLive: true` and deploy. The banner disappears.
   `WR_FORCE_LIVE=1` opens both sides on the server regardless of `config.js`. It is for the tests and for a Preview you are testing. Never set it in Production.
4. Lawyer review of the updated terms first (see below). Supply before demand: tradies online in each postcode before any customer ads.

## Decisions to confirm (marked TBC in config.js and in the terms)

1. **Payout auto-release: 48 hours** after "Job complete" if the customer doesn't confirm or report a problem (was 20 business days in the old drafts). Shorter keeps tradies happy; the customer can still complain after that and you can refund from the sheet.
2. **Share of quoted repair work: 30%**, same as call-outs (`fees.quoteShare`). Repairs are now quoted and paid in the app, which keeps money on-platform. The terms drafts were updated to match and flagged for the lawyer.
3. **Late arrival:** the customer still pays the call-out and the tradie's share is forfeited (InaSec keeps it). Consider refunding the customer instead.
4. **Phone numbers:** once booked, the customer sees the tradie's mobile and the tradie sees the customer's, so they can call. There's no number masking yet.
5. **Prices live in `config.js`** (one place for the apps, the server and the tests). The Config tab in the sheet is now for the sheet's own formulas and emails.

## What changed in the code

- `db/schema.sql`: production schema (users, tradies, jobs, dispatches, offers, quotes, payments, payouts, events, push).
- `api/v1.js`: the whole API in one function. Logic in `api/_lib/` (`customer.js`, `tradie.js`, `jobs.js`, `money.js`, `ops.js`).
- `api/stripe-webhook.js`: the backup path for bookings, 3-D Secure quotes, payout accounts and chargebacks.
- `app/pro.html` + `pro.js`: the production tradie app (sign-in, application, documents, payouts setup, online, offers, job, quotes, earnings, profile). The old prototype is `app/pro-demo.html` and still opens while `tradieLive` is false.
- `app/lib/live.js` + `api-live.js`: sign-in, API, push and Stripe for both apps. `app/sw.js`: notifications.
- `ops/apps-script/Code.gs`: sync from the app, ops edits back to the app, alerts. The old web endpoints switch off once `app_api_url` is set.
- `apply.html` now sends tradies into the app to apply, so there's one tradie record.
- Tests: `tests/api.test.js`, `tests/sheet-sync.test.js`, `tests/ui.test.js` (both apps clicked through end to end).

---

## 31 October 2026 additions (fix list)

### Fee cards
Each tradie's call-out prices (arrive in 30 min / within 1 hour / later today) and InaSec' share live in the
`fee_cards` table, managed from the Ops sheet's **Fee cards** tab (paste the new `ops/apps-script/Code.gs`, then run
**1. Set up or repair the sheet** to create the tab). Blank `tradie_id` = everyone, blank `trade` = every repair type,
most specific card wins, no card = the defaults in `config.js`. The price and share are copied onto each offer, so a
card change only affects new offers. The customer never sees the share.

### Masked messages and calls (`api/_lib/relay.js`)
| Env var | What |
|---|---|
| `SMS_RELAY_NUMBER` | A rented mobile number that can receive texts (ClickSend dedicated number, or a Twilio number). Customer/tradie messages are sent from it so replies come back to us. Until it's set, messages still work in the app and are texted one-way with a link back to the chat. |
| `RELAY_WEBHOOK_KEY` | 24+ random characters. Protects the inbound webhooks below. |
| `VOICE_USER`, `VOICE_KEY`, `VOICE_NUMBER` | Twilio account SID, auth token and the voice-capable number. Until set, the Call buttons say "message instead". The same Twilio number can be `SMS_RELAY_NUMBER` too. |

Point the provider at:
- inbound SMS: `https://inasec.com.au/api/v1/sms/inbound?key=<RELAY_WEBHOOK_KEY>` (POST)
- inbound voice (Twilio "A call comes in"): `https://inasec.com.au/api/v1/voice/inbound?key=<RELAY_WEBHOOK_KEY>` (POST)

### Can't get in
First tap needs a GPS fix within 200 m of the address and a door photo (stored privately at `jobs/<job>/no-access.*`,
deleted after `contact.evidenceDays`, 90 by default). The customer is texted. The job can only be finished as a call-out
after the wait **and** at least one call or message to the customer through the app.

### Severe weather alerts (`api/_lib/weather.js`)
Reads the Bureau of Meteorology NSW warnings feed from `ops/tick` (called by the sheet sync, at most every 15
minutes). A warning naming storms, flooding, heavy rain or damaging winds for Sydney is pushed to every approved tradie
and texted to those who are offline, once. Tradies reply STOP to stop the texts. Settings: `config.js weatherAlerts`.

### Address autofill
Photon (photon.komoot.io, OpenStreetMap, no key) in `assets/js/address.js`. Fair-use public service; if volume grows,
swap `PROVIDER` for Google Places or a paid Photon/Geoapify plan.
