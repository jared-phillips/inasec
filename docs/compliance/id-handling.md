# Tradie ID and document handling

## The rule

Photo ID, licence copies and insurance certificates never go into the Ops sheet, Google Drive, Gmail, Apps Script or chat apps. They go straight from the tradie's browser into a private bucket in Sydney. Only the outcome of the check is recorded.

## How it works

- **Upload.** `apply.html` asks `api/upload-url` (Vercel) for a one-time signed URL and uploads each file straight to Supabase Storage, bucket `tradie-docs` (private, Sydney).
- **Application.** The form fields, the `docs_ref` folder key and the list of documents received (no files, no file names) go to the Apps Script web app, which writes the Tradies row in the Ops sheet.
- **Check.** The `check_id_link` column in the Tradies tab opens `/admin/` (Vercel). `api/admin/docs` issues 5-minute view links and logs every view. Recording Passed or Failed deletes the photo ID straight away and stamps the result in the Ops sheet through a server-to-server call protected by `OPS_SHARED_SECRET`.
- **Backstop.** A daily Vercel cron (`api/cron/purge-ids`) deletes any photo ID older than 30 days and marks the record Expired.
- **Monitor.** The Apps Script Privacy Monitor runs daily at 7am, writes the `privacy_flag` column and emails ops if anything needs fixing. On Mondays it adds a row to the Evidence log tab.

## Ops sheet fields (Tradies tab)

| Field | Purpose |
|---|---|
| docs_ref | Folder key in storage (a random UUID, means nothing on its own) |
| docs_received | Which documents arrived: id, licence, insurance |
| id_check | Blank (not checked yet), Passed, Failed or Expired |
| id_checked_at / id_checked_by | When and who |
| id_deleted_at | When the ID file was deleted. Must be filled once the check is done. |
| id_check_note | A short note. Never write an ID number here. |
| check_id_link | Formula. Opens the check screen. Disappears once the ID is deleted. |
| privacy_flag | Written by the Privacy Monitor. Not blank means a control has failed. |

## One-time setup (about 30 minutes)

1. **Supabase.** Create a project in region **ap-southeast-2 (Sydney)**. In the SQL editor, run:

        -- Private bucket, 10 MB limit, photos and PDFs only
        insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
        values ('tradie-docs', 'tradie-docs', false, 10485760, array['image/jpeg','image/png','image/heic','application/pdf']);
        -- No public or anon access. Only the service role (server) can read or write.
        create table public.doc_access_log (
          id bigint generated always as identity primary key,
          at timestamptz not null default now(),
          actor text not null, action text not null, docs_ref text, detail text
        );
        alter table public.doc_access_log enable row level security;  -- server only

2. **Vercel environment variables** on the app project:
    - SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, DOCS_BUCKET=tradie-docs
    - OPS_SCRIPT_URL: the Apps Script web app /exec URL
    - OPS_SHARED_SECRET: 40 or more random characters (generate it in a password manager)
    - ADMIN_TOKEN=jared:(32+ random characters). Add a name:token pair per reviewer, comma-separated.
    - ID_MAX_DAYS=30
    - ALLOWED_ORIGIN=https://wizzrepairs.com.au
    - CRON_SECRET is set by Vercel automatically when crons are enabled.
3. **Apps Script.** In the Ops sheet, open Extensions > Apps Script > Project settings > Script properties. Add `OPS_SHARED_SECRET` with the same value as Vercel. On the Config tab, set `admin_url` to the app's `/admin/` address.
4. **Test.**
    1. Apply with a test ID image.
    2. Click Check ID on the new Tradies row and confirm the image shows.
    3. Record Passed.
    4. Confirm the file is gone in Supabase, id_deleted_at is set, and there are 2 rows in doc_access_log.

## Checking an application

1. Open the tradie's row in the Ops sheet and click **Check ID**. Enter your admin key once per browser session.
2. Check:
    - The name matches the application and the licence.
    - The ID is current and looks genuine.
    - The licence matches the NSW register result.
    - The certificate shows at least $5M public liability.
3. Click **Passed** or **Failed**. Either one deletes the photo ID straight away.
4. Don't download, screenshot, print or forward ID. If you have to discuss a document, refer to it by docs_ref.

## When a control fails

| Problem | What to do |
|---|---|
| ID or an ID number found in the Ops sheet | Delete it now. Google Sheets keeps old values in version history, so also: File > Make a copy (the copy has no history), check the copy, point the Apps Script and Vercel at the copy, then delete the old file and empty Drive's trash. Log it on the Incidents tab and assess it under the breach plan. |
| ID arrives by email | Reply with the secure upload link. Delete the email and empty it from Gmail's Trash. Add a line to the Evidence log. |
| ID found in Google Drive | Delete it and empty Drive's trash. Log it on the Incidents tab. |
| ID checked but no deletion recorded | Open Check ID. If documents still show, record the result again, which deletes them. If nothing shows, set id_deleted_at by hand and note it. |
| ID waiting more than 7 days | Check it today. If you can't reach the tradie, Fail it. The cron deletes it at 30 days regardless. |
| Vercel cron failed (monthly check) | Fix the cause, then run /api/cron/purge-ids manually from the Vercel dashboard. |
