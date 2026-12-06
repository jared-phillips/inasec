# Ops: Google Sheets + Apps Script

**22 Oct 2026: production mode.** The apps now run on Vercel + Neon Postgres (`api/v1.js`, `db/schema.sql`). Once Config > `app_api_url` is set, this sheet becomes a live mirror and the ops console:

- `syncFromApp()` runs every 15 minutes (not every minute, so the Neon database can sleep between pulls). It first calls `POST {app_api_url}/ops/tick` (closes requests with no offers, releases due payouts, marks idle tradies offline, checks storm warnings; ops is emailed if it fails 4 times in a row), then `GET {app_api_url}/ops/export?since=<cursor>` with `Authorization: Bearer OPS_SHARED_SECRET`. It upserts Tradies, Jobs, Offers, Quotes, Payments, Payouts and Waitlist by key (input columns only; formulas and sheet-only columns like `id_check` are kept) and emails ops the alerts.
- `onOpsEdit()` (installable onEdit) sends your edits back with `POST {app_api_url}/ops/action`: Tradies `status`, `notes`, `google_rating`/`google_count`; Jobs `notes` and the `ops_action` dropdown (`hold_payout`, `release_payout`, `cancel_and_refund`).
- The old web endpoints (jobRequest, offer, jobStatus, jobConfirm, tradieApply, tradieOnline, the GET job read) answer `use_app`. `serverAction` (ID check screen, ID purge) still works.
- Setup: `docs/production-setup.md`, step 7. Tests: `tests/sheet-sync.test.js`.

The rest of this page describes the pilot (sheet-only) mode, used while `app_api_url` is blank.

The operations back end moved from Airtable + Make to Google Workspace on 15 October 2026.

| Was | Now |
|---|---|
| Airtable base `Tradetap` (appk7kjF6OfE7b6vs) | Google Sheet **InaSec Ops** (Drive: InaSec/02 Operations) |
| 14 Make scenarios + Privacy Monitor | `apps-script/Code.gs`, pasted into the sheet (Extensions > Apps Script) |
| Make webhook URLs in `config.js` | One Apps Script web app URL: `appsScriptUrl` in `config.js` |
| Calendly | Google Calendar appointment schedule: `bookingPageUrl` in `config.js`, `booking_page_url` on the Config tab |
| Airtable token in Vercel | `OPS_SCRIPT_URL` + `OPS_SHARED_SECRET` in Vercel; same secret in Apps Script script properties |

Step-by-step setup: the **InaSec setup runbook** Google Doc (Drive: InaSec/01 Setup and admin).

## Endpoint contract

`POST appsScriptUrl` with `Content-Type: text/plain` (avoids a CORS preflight) and a JSON body with an `event` field. Always HTTP 200; check `ok` in the JSON.

| event | Body | Returns |
|---|---|---|
| tradieApply | `{tradie:{...apply form fields, docs_ref, docs_received}}` | `tradie_id, verified, needs_review` |
| onboardingBooked | `{email, when}` | |
| jobRequest | `{trade, issue, description, when, address, postcode, access, customer_name, customer_mobile, customer_email}` | `job_id, job_token, booking_fee, eligible` or `error: outside_zone / closed / paused` |
| offer | `{job_id, tradie_id, eta_min}` or `{job_id, tradie_id, withdrawn:true}` | `offer_ref, call_out, customer_total` (priced from the Config tab, never from the app) |
| jobStatus | `{job_id, status, offer_ref?, tradie_id?, job_token?, note?}` | for `cancelled`: `cancel_fee, why` |
| jobConfirm | `{job_id, rating, review, job_token?}` | |
| waitlist | `{mobile, postcode, trade}` | |
| tradieOnline | `{tradie_id, online}` | |
| serverAction | `{secret, action: getTradie / idCheck / idPurged, ...}` | Vercel only |

`GET appsScriptUrl?job_id=WR-XXXXX&token=...` returns the job's status, up to 3 offers (with totals) and the current cancellation terms, for the customer app to poll.

## Limits to know

- Fine for a pilot: each call takes 1 to 3 seconds and Apps Script runs about 30 at once. When volume grows, move Jobs and Offers to Supabase Postgres (`docs/data-model.sql`) and keep the sheet for back-office work.
- No push notifications from Apps Script. In the pilot, the new-job email to ops lists the online tradies to phone. OneSignal comes later through Vercel.
- Stripe stays on Vercel. Secret keys never go in Apps Script.
- Tradie events trust `tradie_id` until tradie sign-in exists. Keep `live: false` until then.
- Testing locally: there's a Node harness approach (mocked SpreadsheetApp) used to check `setup()` and `selfTest()` before release; the in-sheet **Run self-test** menu item is the real check.
