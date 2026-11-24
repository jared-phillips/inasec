# WhatsApp ops agent

Run InaSec from your phone by messaging a WhatsApp number. Only your number gets an answer.

| You send | What happens |
| --- | --- |
| "How are we going today?" | Headline numbers: tradies by status, online now, jobs, payouts, alerts |
| "Who's stuck on payouts?" / "Show me job WR-AB123" | Looks it up in the same rows the Ops sheet mirrors. Mobiles are masked |
| "Approve Bondi Sparks" / "Hold the payout on WR-AB123" | **Proposes** the change and reads it back. Nothing happens until you reply **YES** (NO drops it; it lapses after 15 min) |
| "Can we show the tradie's suburb on the offer card?" | Proposes a GitHub issue. On YES it's opened with the `claude` label; Claude Code builds it on a branch and opens a pull request for you to review. Nothing merges itself |
| (nothing) | New ops alerts are forwarded as they happen, once each, from the Ops sheet's 1-minute sync |

Actions it can propose are exactly what the Ops sheet can do: tradie status, notes, Google rating, re-check, onboarding call done, credential checked, confirm arrival, hold or release a payout, cancel and refund, save a fee card.

## Set it up (about 45 minutes)

### 1. Meta (WhatsApp Cloud API)
1. developers.facebook.com > My Apps > Create app > type **Business**. Add the **WhatsApp** product.
2. WhatsApp > API Setup gives you a test number and its **Phone number ID**. Add your own mobile as a recipient and verify it. The test number is enough for one person; move to a real number later (it needs Meta Business verification, which needs the Pty Ltd).
3. Business Settings > Users > System users > Add (Admin) > Generate token for this app with `whatsapp_business_messaging` and `whatsapp_business_management`. That's the permanent **WA_TOKEN**.
4. App settings > Basic > **App secret** (WA_APP_SECRET).
5. WhatsApp > Configuration > Webhook: Callback URL `https://inasec.com.au/api/whatsapp`, Verify token = the WA_VERIFY_TOKEN you choose below. Then subscribe to the **messages** field.
6. Optional, for alerts when you haven't messaged in 24 hours: WhatsApp Manager > Message templates > new **Utility** template named `ops_alert`, body `InaSec alert: {{1}}`. Meta only allows free text inside a 24-hour window after your last message.

### 2. Vercel > wizzrepairs (InaSec) > Settings > Environment Variables (Production)
| Name | Value |
| --- | --- |
| WA_TOKEN | the system user token |
| WA_PHONE_NUMBER_ID | from API Setup |
| WA_APP_SECRET | from App settings |
| WA_VERIFY_TOKEN | any random string, 20+ characters |
| WA_OWNER | your mobile, digits only: `614xxxxxxxx` |
| ANTHROPIC_API_KEY | console.anthropic.com > API keys |
| GITHUB_TOKEN | GitHub > Settings > Developer settings > Fine-grained token, repo `tradetap`, **Issues: read and write** only |
| WA_ALERT_TEMPLATE | `ops_alert` (only if you made it) |
| WA_MODEL | optional; defaults to `claude-sonnet-5-5` |

Redeploy after adding them.

### 3. GitHub (for product changes)
1. Rename `github/` to `.github/` in the repo. No workflow runs until you do (this also switches on the test suite).
2. Settings > Secrets and variables > Actions > `ANTHROPIC_API_KEY`.
3. Issues > Labels > create `claude`.
4. Pull requests opened by the action use GitHub's own token, which doesn't start other workflows, so run the tests on a PR by pushing any commit to it, or tick "Allow GitHub Actions to create and approve pull requests" and add a GitHub App token later.

### 4. Try it
Message the number "hi", then "how many tradies are waiting for approval?". Check Vercel > Logs for `/api/whatsapp` if nothing comes back.

## How it's kept safe
- **One number.** Anything from another number is dropped with no reply.
- **Signed.** Every webhook is checked against your Meta app secret. Unsigned or altered posts are refused.
- **YES is enforced in code, not by the model.** Claude can only store a proposal. Your literal YES runs that one stored proposal, once. A retried webhook can't run it twice.
- **Personal information.** Phone numbers are masked before anything goes to Claude. Customer names and addresses can still be sent when you ask about a job, so the privacy policy should name Anthropic (and Meta) as service providers. Add it to the lawyer list.
- **Code changes go through review.** The agent can open an issue. It can't push, merge or deploy.

## Running cost
Claude API: roughly 1–3 cents a question. WhatsApp: conversations you start are free; alert templates outside the 24-hour window carry a small Meta charge per message. Budgeted at $40/month in P&L v3.

## Files
`api/whatsapp.js` (webhook), `api/_lib/whatsapp.js` (agent), `tests/whatsapp.test.js`, `github/workflows/claude.yml`. Tables `wa_messages`, `wa_pending`, `wa_state` are created on first use. Alerts are sent from the `ops/export` route in `api/v1.js`.
