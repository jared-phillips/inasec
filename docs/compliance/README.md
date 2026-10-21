# Compliance controls

This register covers the two launch blockers:

- **Consumer law:** show the total price before payment, and apply a fair cancellation fee.
- **Privacy:** keep ID and documents out of everyday tools, delete ID after the check, and follow the Privacy Act in full.

Every control has an owner, a frequency and evidence that it ran. Automated controls fail loudly. Manual controls leave a record.

**Owner** is Jared until a second person joins. Reassign by changing this file.

## Control register

| ID | Risk | Control | Type | Frequency | Evidence |
|---|---|---|---|---|---|
| **Pricing** | | | | | |
| P1 | A price appears without the booking fee (drip pricing, ACL s48) | `TT_total()` in config.js is the only way any screen works out a price. Tests fail if an offer card, the pay screen, the book button, the homepage or the terms show a figure that isn't the total. | Automated | Every push (GitHub Actions) | Green "Compliance checks" run on the commit |
| P2 | Prices drift between config, site and terms | Tests compare config tiers to the homepage and terms tables | Automated | Every push | As P1 |
| P3 | A new screen or ad shows a price outside the app | Release checklist item: every new price, ad or social post shows the total first, with "incl. $6.99 booking fee" | Manual | Each release or campaign | Ticked checklist in the release PR |
| P4 | Charged amount differs from the amount shown | Monthly sample: compare 10 Stripe charges with the Jobs tab (tier, total, cancel fee) | Manual | Monthly | Row in the Evidence log tab |
| **Cancellation** | | | | | |
| C1 | Customer charged a fee they weren't told about | The fee is shown on the pay screen before booking and stated again before cancelling. Tests fail if either is removed. | Automated | Every push | As P1 |
| C2 | App and server disagree on the fee | `TT_cancelTerms()` is the single rule. The live cancel endpoint must call it server-side, never trust the app. Tests cover 8 scenarios. | Automated | Every push | Test output |
| C3 | Fee isn't a genuine estimate of the tradie's loss (UCT) | Quarterly review of cancelled jobs: how far did tradies travel, and is $49 / $35 still fair? Record the decision. | Manual | Quarterly | Row in the Evidence log tab |
| C4 | Disputed cancellation fees | Any complaint about a fee is refunded first and reviewed second during the first 3 months | Manual | As raised | Jobs tab, problem column |
| **Privacy** | | | | | |
| D1 | ID stored in the Ops sheet, Drive, email or Apps Script | Files upload straight to private storage. The apply form sends no files or file names, and tests enforce it. The Ops sheet has no attachment columns at all. | Automated + design | Every push | Test output |
| D2 | A document or ID number ends up in the Ops sheet, Drive or email anyway | The privacy_flag column, written by the daily Apps Script **Privacy Monitor**, which emails the owner | Automated | Daily, 7am | Monitor email, plus a weekly row in the Evidence log tab |
| D3 | ID kept after it's checked | The ID check screen deletes the ID when you record Passed or Failed, and stamps `id_deleted_at` | Automated | Each check | Ops sheet fields plus `doc_access_log` |
| D4 | ID never checked, so never deleted | Daily Vercel cron `purge-ids` deletes any ID older than 30 days and marks the record Expired | Automated | Daily, 3 to 4am Sydney | Vercel cron log and `doc_access_log` rows |
| D5 | ID waits too long for a check | `privacy_flag` raises it after 7 days, and the Monitor emails | Automated | Daily | Monitor email |
| D6 | Wrong people can see documents | Admin keys are per person, links expire in 5 minutes and every view is logged. Quarterly access review: remove leavers, rotate keys. | Manual | Quarterly, plus when anyone leaves | Row in the Evidence log tab |
| D7 | Server secrets leak into the browser | Tests fail if a service key or the shared secret appears in front-end files | Automated | Every push | Test output |
| D8 | Retention not followed for other data | Retention review against `retention.md`: delete what's past its period | Manual | Quarterly | Row in the Evidence log tab |
| D9 | Breach handled badly or late | `data-breach-response.md`. Assess within 30 days and notify OAIC and the people affected if serious harm is likely. | Manual | On incident, plus a yearly dry run | Incidents tab (the incident form writes here) |
| D10 | Policy and practice drift apart | Tests check the privacy policy states the 30-day ID limit. The yearly policy review re-reads `privacy.html` against this register. | Automated + manual | Every push, plus yearly | Test output and evidence log |
| D11 | Access and correction requests missed | privacy@ inbox checked daily. Respond within 30 days. | Manual | Daily | Requests tab (the privacy request form writes here) |
| **Workspace** | | | | | |
| W1 | A team Google account is taken over | 2-Step Verification enforced for everyone; passkey or security key on the super admin; Alert center emails on suspicious sign-ins | Automated + design | Always on | Admin console settings, checked in the D6 review |
| W2 | Customer data forwarded or shared outside the team | Automatic forwarding off; Drive link sharing defaults to Restricted; files live in the WizzRepairs shared drive | Design | Always on | Admin console settings, checked in the D6 review |
| **Release gate** | | | | | |
| R1 | Launching with undecided legal text | `RELEASE=1` test fails while any `class="decide"` or draft banner remains. It runs on the `release` branch. | Automated | Each release | Green release run |

## Calendar

| When | Do |
|---|---|
| Every push | GitHub Actions runs `node --test tests/*.test.js`. Fix before merging. |
| Daily | Check the privacy@ inbox. The purge cron runs by itself. |
| Daily | Read the ops summary email and any Privacy Monitor email. No privacy email means clean. |
| 1st of the month | P4 charge sample. Check that Vercel cron runs succeeded over the last 30 days. |
| Quarterly (Jan, Apr, Jul, Oct) | C3 fee review, D6 access review, D8 retention review |
| Yearly (October) | Policy review (D10), breach dry run (D9), re-read the UCT review |

## Where things are

- **Ops sheet** (Drive: WizzRepairs/02 Operations/WizzRepairs Ops): Evidence log, Requests and Incidents tabs, and the privacy_flag column.
- **Apps Script** (in the Ops sheet, Extensions > Apps Script; source in the repo at `ops/apps-script/Code.gs`): the Privacy Monitor, reminders and the monthly and quarterly compliance emails.
- **Tradie ID and document handling**: the ID check procedure, storage setup and what to do when a control fails.
- **Retention schedule**: what's kept, where, and for how long.
- **Data breach response plan**: the Notifiable Data Breaches plan.
- `tests/compliance.test.js` in the repo: the automated checks.
- `docs/compliance/github-workflow.yml` in the repo runs the checks on every push. **To switch on, copy it to `.github/workflows/compliance.yml` and commit.**
