# Tradie ID and document handling

## The rule

Photo ID, licence copies and insurance certificates never go into Airtable, Make, email or Slack. They go straight from the tradie's browser into a private bucket in Sydney. Only the outcome of the check is recorded.

## How it works

```
apply.html ──(file)──> api/upload-url ─signed URL─> Supabase Storage "tradie-docs" (private, Sydney)
     └──(form fields + docs_ref, no files)──> Make: TT | Tradie Onboarding ──> Airtable Tradies
Airtable "Check ID" link ──> /admin/ ──> api/admin/docs
        GET:  5-minute view links, logged
        POST: Passed/Failed -> ID deleted, Airtable stamped, logged
Vercel cron daily ──> api/cron/purge-ids: any ID older than 30 days is deleted, record set to Expired
Make: TT | Privacy Monitor (weekly) ──> emails any record whose privacy_flag isn't empty
```

## Airtable fields (Tradies)

| Field | Purpose |
|---|---|
| docs_ref | Folder key in storage (a random UUID, means nothing on its own) |
| docs_received | Which documents arrived: id, licence, insurance |
| id_check | Pending, Passed, Failed or Expired |
| id_checked_at / id_checked_by | When and who |
| id_deleted_at | When the ID file was deleted. Must be filled once the check is done. |
| id_check_note | A short note. Never write an ID number here. |
| Check ID | Opens the check screen. Disappears once the ID is deleted. |
| privacy_flag | Non-empty means a control has failed |
| LEGACY id_file / licence_file / insurance_file | Must stay empty. Delete these fields in the Airtable UI once you've confirmed they're empty. |

## One-time setup (about 30 minutes)

1. **Supabase.** Create a project in region **ap-southeast-2 (Sydney)**. Then run:
   ```sql
   -- Private bucket, 10 MB limit, photos and PDFs only
   insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
   values ('tradie-docs', 'tradie-docs', false, 10485760, array['image/jpeg','image/png','image/heic','application/pdf']);

   -- No public or anon access. Only the service role (server) can read or write.
   -- (RLS is on for storage.objects by default; add no policies for anon/authenticated.)

   create table public.doc_access_log (
     id bigint generated always as identity primary key,
     at timestamptz not null default now(),
     actor text not null, action text not null, docs_ref text, detail text
   );
   alter table public.doc_access_log enable row level security;  -- server only
   ```
2. **Vercel environment variables.** Set these on the app project:
   - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `DOCS_BUCKET=tradie-docs`
   - `AIRTABLE_TOKEN`: a new personal access token scoped to the Tradetap base, with `data.records:read` and `data.records:write` only
   - `AIRTABLE_BASE=appk7kjF6OfE7b6vs`, `AIRTABLE_TRADIES=tbl2xxjGPU9aLKI1a`
   - `ADMIN_TOKEN=jared:<32+ random chars>`. Add a `name:token` pair per reviewer, comma-separated.
   - `ID_MAX_DAYS=30`
   - `ALLOWED_ORIGIN=https://tradetap.com.au`
   - `CRON_SECRET` is set by Vercel automatically when crons are enabled.
3. **Airtable.** Replace `REPLACE-WITH-VERCEL-APP` in the **Check ID** formula with the app domain.
4. **Make.** Turn on **TT | Privacy Monitor** at the same time as **TT | Tradie Onboarding**.
5. **Test.**
   1. Apply with a test ID image.
   2. Open Check ID and confirm the image shows.
   3. Record Passed.
   4. Confirm the file is gone in Supabase, `id_deleted_at` is set, and there are 2 rows in `doc_access_log`.

## Checking an application

1. Open the tradie's record in Airtable and click **Check ID**. Enter your admin key once per browser session.
2. Check:
   - The name matches the application and the licence.
   - The ID is current and looks genuine.
   - The licence matches the NSW register result.
   - The certificate shows at least $5M public liability.
3. Click **Passed** or **Failed**. Either one deletes the photo ID straight away.
4. Don't download, screenshot, print or forward ID. If you have to discuss a document, refer to it by `docs_ref`.

## When a control fails

| Monitor message | What to do |
|---|---|
| File in a legacy Airtable attachment field | Delete the file from the field now, and empty the base trash. Find out how it got there. Log it in `evidence-log.md` as an incident. If it was ID, treat it under the breach plan, step 1 (assess). |
| ID checked but no deletion recorded | Open Check ID. If documents still show, record the result again, which deletes them. If nothing shows, set `id_deleted_at` by hand and note it. |
| ID waiting more than 7 days | Check it today. If you can't reach the tradie, Fail it. The cron deletes it at 30 days regardless. |
| Vercel cron failed (monthly check) | Fix the cause, then run `/api/cron/purge-ids` manually from the Vercel dashboard. |
