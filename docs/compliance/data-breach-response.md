# Data breach response

This plan follows the Notifiable Data Breaches scheme (Privacy Act Part IIIC). WizzRepairs follows it whether or not the small business exemption applies.

**Owner:** Jared. **Backup:** to be named before launch.

**First, record it.** Anyone who spots a possible breach fills in the incident form (Drive: WizzRepairs/05 Forms). It lands on the Incidents tab and emails ops.

1. **Contain (same day).**
    - Revoke or rotate the exposed key: the Blob read-write token (Vercel > Storage > wizzrepairs-docs), AUTH_SECRET (signs everyone out), the ClickSend API key, a Google account password or session (Admin console: reset password, sign out of all sessions), OPS_SHARED_SECRET, admin tokens, or Apps Script deployment.
    - Remove the exposed files or links.
    - Keep the evidence: logs and `doc_access_log`.
2. **Assess (as fast as possible, within 30 days).**
    - What information was involved? ID documents, addresses and phone numbers are high risk.
    - Whose information, and how many people?
    - Who got it?
    - Is serious harm likely, such as identity theft or someone turning up at a customer's home?
    - Can the harm be prevented, for example by getting the data deleted or rotating credentials?
3. **Notify (if serious harm is likely).**
    - Submit the OAIC Notifiable Data Breach form (oaic.gov.au).
    - Tell the affected people what happened, what information was involved, and what they should do. For exposed ID, they should contact the issuing agency, consider replacing the document, and consider IDCARE (1800 595 160).
    - Tell Stripe if payment data could be involved.
4. **Review (within 2 weeks).**
    - Record the root cause and the fix on the Incidents tab and in the Evidence log.
    - Add or change a control in the register.

**Yearly dry run.** Take a pretend case ("an ID image found in the Ops sheet or in Gmail") through steps 1 to 4 and log it.
