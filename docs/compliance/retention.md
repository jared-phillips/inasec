# Retention schedule

This schedule must match section 10 of the privacy policy. Review it quarterly (control D8).

| Information | Where | Keep for | How it's deleted |
|---|---|---|---|
| Tradie photo ID | Supabase `tradie-docs` (Sydney) | Until checked, and 30 days at most | Automatic: on check, plus the daily purge |
| Licence copy and insurance certificate | Supabase `tradie-docs` | While the tradie is active, then 12 months after they leave | Quarterly review: delete the `docs_ref` folder |
| Outcome of ID check (no ID number) | Airtable Tradies | Life of the tradie record | With the record |
| Unsuccessful application | Airtable, Supabase | 12 months | Quarterly review |
| Customer address, booking and payment records | Airtable Jobs, Stripe | 7 years (tax) | Yearly review |
| Problem photos and job messages | Airtable Jobs (`photos`) | 12 months after the job, unless disputed | Quarterly review: clear the field |
| References' names and phones | Airtable Tradies | Until the application is decided, then 3 months | Quarterly review: clear the fields |
| Waitlist | Airtable Waitlist | Until launched in the area, or the person asks to be removed | On request, or at area launch |
| Document access log | Supabase `doc_access_log` | 2 years | Yearly delete of older rows |
| Make execution history | Make | Make's default (30 days or less). Never put documents in payloads. | Automatic |
