# Data breach response

This plan follows the Notifiable Data Breaches scheme (Privacy Act Part IIIC). Tradetap follows it whether or not the small business exemption applies.

**Owner:** Jared. **Backup:** to be named before launch.

1. **Contain (same day).**
   - Revoke or rotate the exposed key: Supabase service key, Airtable token, admin tokens, or Make connection.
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
   - Record the root cause and the fix in `evidence-log.md`.
   - Add or change a control in the register.

**Yearly dry run.** Take a pretend case ("an ID image found in a legacy Airtable field") through steps 1 to 4 and log it.
