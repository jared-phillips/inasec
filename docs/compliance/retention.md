# Retention schedule

This schedule must match section 10 of the privacy policy. Review it quarterly (control D8).

| Information | Where | Keep for | How it's deleted |
|---|---|---|---|
| Tradie photo ID | Vercel Blob `wizzrepairs-docs` (Sydney) | Until checked, and 30 days at most | Automatic: on check, plus the daily purge |
| Licence copy and insurance certificate | Vercel Blob `wizzrepairs-docs` | While the tradie is active, then 12 months after they leave | Quarterly review: delete the `docs_ref` folder |
| Outcome of ID check (no ID number) | Ops sheet, Tradies tab | Life of the tradie record | With the record |
| Unsuccessful application | Ops sheet, Vercel Blob | 12 months | Quarterly review |
| Customer address, booking and payment records | Ops sheet, Jobs tab, Stripe | 7 years (tax) | Yearly review |
| Problem photos and job messages | Vercel Blob (key in the Jobs tab `photos_ref`) | 12 months after the job, unless disputed | Quarterly review: delete the files and clear photos_ref |
| Waitlist | Ops sheet, Waitlist tab | Until launched in the area, or the person asks to be removed | On request, or at area launch |
| Tradie's position while driving to a job | Postgres `job_tracking` | Latest position only, until they arrive or the job ends | Automatic, plus the daily purge |
| Tradie's position at arrival or "can't get in" | Postgres `jobs` | With the booking record, 7 years | Yearly review |
| "Can't get in" door photos | Private document storage, `jobs/` | 90 days (`contact.evidenceDays`) | Automatic: daily purge |
| App push tokens (tradie phones) | Postgres `push_devices` | Until sign-out or the account is closed. Not used after 90 days without opening the app | Automatic on sign-out, on account closure, or when Expo reports the app is gone |
| Document access log | Postgres `doc_access_log` | 2 years | Yearly delete of older rows |
| Apps Script execution log | Apps Script | Google default. Never put documents in payloads. | Automatic |
| Complaints and privacy requests | Ops sheet, Requests tab; Google Forms responses | 2 years after closing | Yearly review |
| Incident records | Ops sheet, Incidents tab | 5 years | Yearly review |
| Email | Google Workspace (Gmail) | 7 years for anything about a booking or payment; otherwise 2 years | Yearly review. Never keep ID in email: delete on arrival. |
