# InaSec Pro: the tradie app for iPhone and Android

Native app (Expo / React Native). Everything a tradie does: apply, upload documents, set up payouts, go online, answer jobs, do the job, message and call, get paid, manage their account.

It has no back end of its own. It uses `/api/v1` in this repo, the same as `app/pro.html`, so an account or half-finished application works in both. Trades, prices, postcodes and rules come from `GET /api/v1/app-config` (`assets/js/config.js`), so they change without an app release.

## Try it on this computer

```
npm install && cd mobile && npm install     # from the repo root, once
npm run dev-api                             # a throwaway API: fake Stripe, no texts, nothing saved
EXPO_PUBLIC_API_BASE=http://localhost:4000/api/v1 npm run ios      # or: npm run android, npm run web
```

On a real phone, use the computer's IP address instead of `localhost`. `npm run web` is for a quick look only: there are no job alerts or drive sharing in a browser.

## Get it on phones (EAS builds in the cloud, no Mac needed)

1. Merge and deploy the API changes first. The app needs `app-config`, `push/device`, `tradie/close-account` and `/app/return.html`.
2. `npx eas-cli login`, then `npx eas-cli init`. Set the project ID it prints as `EAS_PROJECT_ID`, on your computer and in EAS environment variables.
3. iPhone: join the Apple Developer Program. EAS creates the certificates and push key when you sign in.
4. Android alerts: make a Firebase project for `au.com.inasec.pro`, give EAS its FCM V1 key, and set `GOOGLE_SERVICES_JSON` to its `google-services.json` (an EAS file variable).
5. `npx eas-cli build --profile preview --platform all` gives install links for test phones.
6. `npx eas-cli build --profile production --platform all`, then `npx eas-cli submit`.

`au.com.inasec.pro` can't change once the app is in a store. Change it in `app.config.ts` first if you want something else.

## Check on real phones before launch

These can't be tested in a browser:

- A new job alert arrives with the app closed and the phone locked, and tapping it opens the job.
- After "On my way", the customer's map keeps moving with the phone locked and with Maps in front, and stops at "I've arrived".
- Stripe payouts setup returns to the app. So does an expired link.
- Camera, photo library and PDF uploads.
- The keyboard doesn't cover the message box or the application form.

## Before the stores review it

- **Reviewers need to sign in.** Sign-in is by SMS, so they need a way in. Decide how (for example a fixed code for one test mobile, on an account that can't take real jobs) and put it in the review notes. Not built: it's a deliberate hole in sign-in, so it's your call.
- **Privacy forms.** Declare: name, email, phone, photos and documents, precise location (only while driving to a job), push token, payment info handled by Stripe. No tracking, no ads.
- **Privacy policy.** Covers location and alerts, but is still a draft. It has to be reviewed and in force first.
- **Closing an account** is in the app (Account, Close account), which both stores require. Ops get an alert, then free the postcodes and follow `docs/compliance/retention.md`.

## Where things are

```
src/app/            One file per screen (Expo Router)
src/state/          session: who's signed in and which part of the app they're in. feed: live jobs, polled every 5 seconds
src/lib/tracking.ts Position while driving, phone locked or not. "While using" permission only
src/lib/push.ts     Job alerts. Server side: api/_lib/push.js
src/lib/api.ts      Every call to the API
src/ui/             Colours, type and components, matching assets/css/tokens.css
scripts/dev-api.js  The throwaway API above
```

To make old versions stop and ask for an update, set `MIN_APP_VERSION` (like `1.2.0`) on the API.
