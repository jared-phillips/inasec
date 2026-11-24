-- InaSec production schema (Postgres 16+, hosted on Neon).
-- Run once in the Neon SQL editor, or: node db/migrate.js (reads DATABASE_URL).
-- Safe to re-run: every statement is "if not exists".
--
-- The Ops Google Sheet mirrors these tables (ops/apps-script/Code.gs pulls every minute using updated_at).
-- Money is stored in dollars as numeric(10,2). Stripe amounts are converted to cents at the edge.

-- ---------------------------------------------------------------- people
create table if not exists users (
  id                 uuid primary key default gen_random_uuid(),
  phone              text unique not null,          -- E.164, e.g. +61400000000
  first_name         text,
  email              text,
  role               text not null default 'customer' check (role in ('customer','tradie','ops')),
  stripe_customer_id text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create table if not exists tradies (
  id                 text primary key,              -- WR-T-XXXXX, same key as the Ops sheet
  user_id            uuid unique not null references users(id),
  status             text not null default 'applied'
                     check (status in ('applied','verifying','active','suspended','rejected','left')),
  first_name         text not null,
  last_name          text not null,
  email              text not null,
  business_name      text not null,
  abn                text not null,
  business_type      text,
  years_operating    text,
  team_size          text,
  website            text,
  google_profile     text,
  trades             text[] not null default '{}',  -- TT_CONFIG.trades[].id
  postcodes          text[] not null default '{}',  -- postcodes they cover (empty = whole zone)
  base_postcode      text,
  work_days          text[] not null default '{}',  -- mon..sun, for planning cover
  vehicle            text,
  licence_number     text,
  licence_type       text,
  licence_expiry     date,
  insurer            text,
  insurance_cover    text,
  insurance_expiry   date,
  wc_policy          text,
  wc_expiry          date,
  referral           text,
  docs_ref           uuid,                          -- folder in private document storage (never the file)
  docs_received      text[] not null default '{}',
  id_check           text,                          -- Passed | Failed, set on the admin ID check screen
  id_checked_at      timestamptz,
  id_checked_by      text,
  id_note            text,
  id_deleted_at      timestamptz,                   -- when the photo ID was destroyed
  abn_status         text,
  abn_entity_name    text,
  licence_status     text,
  verified           boolean not null default false,
  needs_review       boolean not null default true,
  agreed_terms_at    timestamptz,
  online             boolean not null default false,
  online_since       timestamptz,
  last_seen_at       timestamptz,
  stripe_account_id  text unique,
  payouts_enabled    boolean not null default false,
  approved_at        timestamptz,
  saas_free_until    date,                          -- fees.tradieFreeMonths (6) free from approval
  google_rating      numeric(2,1),
  google_count       int,
  rating             numeric(3,2),
  rating_count       int not null default 0,
  jobs_done          int not null default 0,
  late_count         int not null default 0,
  ops_notes          text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

-- ---------------------------------------------------------------- jobs
create table if not exists jobs (
  id                 text primary key,              -- WR-XXXXX
  customer_id        uuid not null references users(id),
  status             text not null default 'offers'
                     check (status in ('offers','booked','on_way','close_by','arrived','completed','confirmed',
                                       'cancelled','no_offers','disputed')),
  trade              text not null,
  issue              text not null,
  description        text,
  when_wanted        text not null default 'now',
  address            text not null,
  postcode           text not null,
  access             text,
  customer_name      text,
  customer_phone     text,
  tradie_id          text references tradies(id),
  offer_id           uuid,
  call_out           numeric(10,2),
  booking_fee        numeric(10,2) not null,
  eta_min            int,
  arrive_by          timestamptz,
  booked_at          timestamptz,
  on_way_at          timestamptz,
  close_by_at        timestamptz,
  arrived_at         timestamptz,
  completed_at       timestamptz,
  confirmed_at       timestamptz,
  cancelled_at       timestamptz,
  cancel_fee         numeric(10,2),
  cancel_reason      text,
  cancelled_by       text,
  late               boolean,
  no_access_at       timestamptz,
  handed_back_by     text[] not null default '{}',  -- tradies who handed this job back
  offers_open_at     timestamptz not null default now(), -- when the job last opened for offers (reset on hand-back)
  rating             int check (rating between 1 and 5),
  review             text,
  customer_rating    int check (customer_rating between 1 and 5),  -- given by the tradie
  problem            text,
  problem_at         timestamptz,
  demo               boolean not null default false,  -- sample data for looking at the apps; purged in one go
  payout_hold        boolean not null default false,
  ops_notes          text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists jobs_status_idx on jobs (status);
create index if not exists jobs_tradie_idx on jobs (tradie_id);
create index if not exists jobs_customer_idx on jobs (customer_id);

-- Which online tradies were shown a job, and until when they can respond.
create table if not exists dispatches (
  job_id             text not null references jobs(id) on delete cascade,
  tradie_id          text not null references tradies(id),
  notified_at        timestamptz not null default now(),
  expires_at         timestamptz not null,
  response           text check (response in ('offered','passed')),
  primary key (job_id, tradie_id)
);

create table if not exists offers (
  id                 uuid primary key default gen_random_uuid(),
  job_id             text not null references jobs(id) on delete cascade,
  tradie_id          text not null references tradies(id),
  status             text not null default 'sent'
                     check (status in ('sent','chosen','not_chosen','withdrawn','expired','handed_back')),
  eta_min            int not null,
  call_out           numeric(10,2) not null,       -- priced on the server from the tier, never from the app
  licence_number     text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (job_id, tradie_id)
);

-- On-site quotes for work beyond the call-out. Approved and paid in the app.
create table if not exists quotes (
  id                 uuid primary key default gen_random_uuid(),
  job_id             text not null references jobs(id) on delete cascade,
  tradie_id          text not null references tradies(id),
  items              jsonb not null,                -- [{ desc, amount }]
  total              numeric(10,2) not null,
  note               text,
  status             text not null default 'sent'
                     check (status in ('sent','approved','declined','paid','failed','withdrawn')),
  decided_at         timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

-- ---------------------------------------------------------------- money
create table if not exists payments (
  id                 uuid primary key default gen_random_uuid(),
  job_id             text not null references jobs(id),
  kind               text not null check (kind in ('call_out','quote')),
  quote_id           uuid references quotes(id),
  stripe_payment_intent text unique,
  stripe_charge      text,
  amount             numeric(10,2) not null,       -- what the customer was asked to pay
  amount_captured    numeric(10,2) not null default 0,
  amount_refunded    numeric(10,2) not null default 0,
  status             text not null default 'pending'
                     check (status in ('pending','held','captured','cancelled','failed','refunded')),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create table if not exists payouts (
  id                 uuid primary key default gen_random_uuid(),
  tradie_id          text not null references tradies(id),
  job_id             text not null references jobs(id),
  kind               text not null check (kind in ('call_out','quote','cancel_fee')),
  payment_id         uuid references payments(id),
  gross              numeric(10,2) not null,
  platform_fee       numeric(10,2) not null,
  amount             numeric(10,2) not null,       -- what the tradie receives
  status             text not null default 'pending'
                     check (status in ('pending','held','released','forfeited','failed','reversed')),
  release_after      timestamptz,
  released_at        timestamptz,
  stripe_transfer_id text unique,
  note               text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (job_id, kind, payment_id)
);
create index if not exists payouts_tradie_idx on payouts (tradie_id, status);

-- ---------------------------------------------------------------- audit, alerts, misc
create table if not exists job_events (
  id                 bigint generated always as identity primary key,
  job_id             text references jobs(id) on delete cascade,
  tradie_id          text,
  kind               text not null,                 -- status name or event (offer, quote_sent, payout_released...)
  actor              text not null check (actor in ('customer','tradie','system','ops')),
  detail             jsonb,
  alert              boolean not null default false, -- emailed to ops by the sheet sync
  created_at         timestamptz not null default now()
);
create index if not exists job_events_created_idx on job_events (created_at);

create table if not exists push_subscriptions (
  endpoint           text primary key,
  user_id            uuid not null references users(id) on delete cascade,
  keys               jsonb not null,
  created_at         timestamptz not null default now()
);

create table if not exists waitlist (
  id                 bigint generated always as identity primary key,
  phone              text,
  postcode           text,
  trade              text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

-- Stripe webhook events already handled (idempotency).
create table if not exists stripe_events (
  id                 text primary key,
  type               text not null,
  created_at         timestamptz not null default now(),   -- when processing started
  processed_at       timestamptz                           -- set once the work is finished; null = unfinished
);

-- ---------------------------------------------------------------- updated_at, used by the sheet sync
create or replace function touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

do $$
declare t text;
begin
  foreach t in array array['users','tradies','jobs','offers','quotes','payments','payouts','waitlist'] loop
    if not exists (select 1 from pg_trigger where tgname = t || '_touch') then
      execute format('create trigger %I before update on %I for each row execute function touch_updated_at()', t || '_touch', t);
    end if;
    execute format('create index if not exists %I on %I (updated_at)', t || '_updated_idx', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- phone sign-in codes
-- One row per code we text out. We store a hash, never the code itself.
create table if not exists phone_codes (
  id          uuid primary key default gen_random_uuid(),
  phone       text not null,                 -- E.164, e.g. +61400000000
  code_hash   text not null,                 -- sha256(code + phone + AUTH_SECRET)
  attempts    int not null default 0,        -- wrong guesses so far
  ip          text,
  sent_at     timestamptz not null default now(),
  expires_at  timestamptz not null,
  used_at     timestamptz
);
create index if not exists phone_codes_phone_idx on phone_codes (phone, sent_at desc);
create index if not exists phone_codes_ip_idx on phone_codes (ip, sent_at desc);

-- ---------------------------------------------------------------- document folders
-- Where each person's uploaded documents live in private storage. The server makes the folder name; the browser never chooses it.
create table if not exists doc_refs (
  user_id       uuid primary key references users(id) on delete cascade,
  ref           uuid not null unique default gen_random_uuid(),
  links_issued  int not null default 0,           -- upload links handed out so far (capped in api/upload-url.js)
  created_at    timestamptz not null default now()
);

-- ---------------------------------------------------------------- document access log
-- Every view, decision, deletion and purge of a tradie document. Written before anything is shown or deleted.
create table if not exists doc_access_log (
  id         bigserial primary key,
  at         timestamptz not null default now(),
  actor      text not null,                 -- reviewer name, or "cron"
  action     text not null,                 -- view | decision:Passed | decision:Failed | deleted | purge
  docs_ref   uuid not null,
  detail     text
);
create index if not exists doc_access_log_ref_idx on doc_access_log (docs_ref, at desc);

-- ---------------------------------------------------------------- part-finished applications
-- A tradie can stop part way through applying and come back. Only the form fields they typed are
-- kept, never the agreement tick boxes: those are affirmed at the moment they actually apply.
-- Uploaded documents are already durable (doc_refs), so between the two nothing is lost.
create table if not exists tradie_drafts (
  user_id    uuid primary key references users(id) on delete cascade,
  data       jsonb not null default '{}',
  step       int not null default 0,          -- which step of the form they reached
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- live location
-- One row per job, overwritten on every fix. Keeping a trail of where a tradie drove is a privacy
-- liability we have no use for: the job already records when they set off and when they arrived, and
-- jobs.arrived_lat/lng keeps the single fix that has any evidentiary value (the moment they tapped
-- "I've arrived", which is what takes the customer's call-out). The row is deleted the moment the job
-- stops being live, and a nightly sweep clears anything left behind.
create table if not exists job_tracking (
  job_id     text primary key references jobs(id) on delete cascade,
  tradie_id  text not null references tradies(id),
  lat        double precision not null,
  lng        double precision not null,
  accuracy_m int,
  heading    int,                 -- degrees from north, null when stationary
  away_m     int,                 -- straight line to the job
  eta_min    int,                 -- estimated from away_m; display only, never the promise
  at         timestamptz not null default now()
);

-- ---------------------------------------------------------------- migrations
-- Safe to re-run. Older databases were built around Firebase sign-in.
alter table users drop column if exists firebase_uid;
alter table tradies add column if not exists id_check      text;
alter table tradies add column if not exists id_checked_at timestamptz;
alter table tradies add column if not exists id_checked_by text;
alter table tradies add column if not exists id_note       text;
alter table tradies add column if not exists id_deleted_at timestamptz;
alter table jobs    add column if not exists demo boolean not null default false;
alter table jobs    add column if not exists lat double precision;
alter table jobs    add column if not exists lng double precision;
alter table jobs    add column if not exists geocoded_at timestamptz;   -- set even on failure, so we don't retry forever
alter table jobs    add column if not exists arrived_lat double precision;
alter table jobs    add column if not exists arrived_lng double precision;
alter table jobs    add column if not exists arrived_accuracy_m int;

-- ---------------------------------------------------------------- fee cards (31 Oct 2026)
-- What each tradie charges for a call-out and what share InaSec keeps. Managed from the Ops sheet's
-- "Fee cards" tab. Scope: tradie_id null = everyone, trade null = every repair type. See api/_lib/fees.js.
create table if not exists fee_cards (
  id            text primary key,                 -- FC-XXXXX
  tradie_id     text references tradies(id),
  trade         text,
  fast          numeric(10,2) not null,           -- there within 30 min
  hour          numeric(10,2) not null,           -- 30 min to an hour
  later         numeric(10,2) not null,           -- later today, or a scheduled window
  platform_pct  numeric(6,4) not null,            -- 0.3000 = InaSec keeps 30% of the call-out
  active        boolean not null default true,
  note          text,
  updated_by    text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index if not exists fee_cards_scope_idx on fee_cards (coalesce(tradie_id, ''), coalesce(trade, '')) where active;
alter table offers add column if not exists platform_pct numeric(6,4);   -- copied from the card when the offer was sent
alter table offers add column if not exists fee_card_id  text;
alter table offers add column if not exists tier         text;           -- fast | hour | hrs3 | later
-- The fourth arrival band (one to three hours), added with the band picker. Existing cards are
-- backfilled to halfway between their one-hour and later-today prices; ops can edit them in the sheet.
alter table fee_cards add column if not exists hrs3 numeric(10,2);
update fee_cards set hrs3 = round((hour + later) / 2, 2) where hrs3 is null;
alter table fee_cards alter column hrs3 set not null;
alter table jobs   add column if not exists platform_pct numeric(6,4);   -- copied from the chosen offer
alter table jobs   add column if not exists window_start timestamptz;    -- "Pick a time": the arrival window the customer chose
alter table jobs   add column if not exists window_end   timestamptz;

-- ---------------------------------------------------------------- messages between customer and tradie
-- Neither side ever sees the other's number. Messages sent in the app are also texted to the other person
-- from our relay number; replies to that text come back through /api/v1/sms/inbound and land here.
create table if not exists messages (
  id          bigint generated always as identity primary key,
  job_id      text not null references jobs(id) on delete cascade,
  sender      text not null check (sender in ('customer','tradie','system')),
  body        text not null,
  via         text not null default 'app' check (via in ('app','sms')),
  texted      boolean not null default false,     -- forwarded to the other person by SMS
  created_at  timestamptz not null default now()
);
create index if not exists messages_job_idx on messages (job_id, id);

-- Masked calls (voice provider bridges both legs; neither number is shown).
create table if not exists calls (
  id          uuid primary key default gen_random_uuid(),
  job_id      text not null references jobs(id) on delete cascade,
  caller      text not null check (caller in ('customer','tradie')),
  provider_id text,
  status      text not null default 'started',
  created_at  timestamptz not null default now()
);
create index if not exists calls_job_idx on calls (job_id);

-- ---------------------------------------------------------------- can't get in: the evidence
alter table jobs add column if not exists no_access_lat        double precision;
alter table jobs add column if not exists no_access_lng        double precision;
alter table jobs add column if not exists no_access_accuracy_m int;
alter table jobs add column if not exists no_access_away_m     int;
alter table jobs add column if not exists no_access_photo      text;      -- private storage path, never the image
alter table jobs add column if not exists no_access_texted_at  timestamptz;
-- Live tracking on a web app stops whenever the app is backgrounded. These two record our nudges so we ask the
-- tradie to bring it back up a couple of times and then leave them alone.
-- Unhappy paths. Why a request found nobody (so the customer gets the true reason and the right next step),
-- when we told the customer their tradie was late, and how the job actually ended.
alter table jobs add column if not exists no_offers_cause text;     -- none_online | all_busy
alter table jobs add column if not exists late_told_at    timestamptz;
-- Repair work is agreed and paid directly between customer and tradie (31 Oct decision), so InaSec never
-- charges it. We still record what was agreed: without it there is nothing to point at when someone disputes.
alter table jobs add column if not exists repair_agreed      numeric(10,2);
alter table jobs add column if not exists repair_note        text;
alter table jobs add column if not exists repair_at          timestamptz;
alter table jobs add column if not exists repair_disputed_at timestamptz;
alter table jobs add column if not exists repair_dispute     text;
-- Couldn't get in: this job grants a credit towards one return visit, spent once (reattempt_used_on).
-- On the later job, `credit` is what came off the price and `reattempt_of` is where it came from.
alter table jobs add column if not exists reattempt_credit  numeric(10,2);
alter table jobs add column if not exists reattempt_used_on text;
alter table jobs add column if not exists credit            numeric(10,2) not null default 0;
alter table jobs add column if not exists reattempt_of      text;
alter table jobs add column if not exists track_nudges     int not null default 0;

-- Someone needs a trade we don't do, or a job outside what the app can take. Better a callback than a
-- request that quietly finds nobody.
create table if not exists callbacks (
  id          bigint generated always as identity primary key,
  phone       text not null,
  trade       text,
  detail      text,
  postcode    text,
  status      text not null default 'new',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
alter table jobs add column if not exists tracking_lost_at timestamptz;

alter table tradies add column if not exists weather_sms boolean not null default true;   -- replied STOP = false

-- ---------------------------------------------------------------- severe weather alerts already sent to tradies
create table if not exists weather_alerts (
  id          text primary key,                   -- the Bureau of Meteorology warning id
  title       text not null,
  area        text,
  issued_at   timestamptz,
  sent_to     int not null default 0,
  created_at  timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'fee_cards_touch') then
    create trigger fee_cards_touch before update on fee_cards for each row execute function touch_updated_at();
  end if;
end $$;
create index if not exists fee_cards_updated_idx on fee_cards (updated_at);

-- ---------------------------------------------------------------- credentials (5 Nov 2026)
/*
  Every licence, certificate and check we hold for a tradie, one row per credential.

  Replaces the single licence/insurance/workers-comp columns on `tradies`, which could only ever hold one of
  each: a tradie with both an electrical and a plumbing licence, or a licence in two states, had nowhere to put
  the second. Those columns are still written for the Ops sheet and older code, from the rows here.

  `how` is the promise we can make about it: register | stripe = we checked it (verified), declared = the
  tradie's word with the document on file. `covers` comes from assets/js/config.js: expiry pauses the trades
  that credential covers and nothing else, so an expired certificate never shuts an account.
*/
create table if not exists tradie_credentials (
  id                 uuid primary key default gen_random_uuid(),
  tradie_id          text not null references tradies(id) on delete cascade,
  kind               text not null,                 -- config.credentials[].kind
  state              text,                          -- NSW | QLD | VIC, for licences
  number             text,                          -- licence or policy number
  issuer             text,                          -- insurer, or the licensing body
  detail             text,                          -- cover amount, licence class, warranty months
  expiry             date,
  issued_on          date,                          -- police checks: when it was issued
  status             text not null default 'declared'
                     check (status in ('declared','verified','failed','expired','removed')),
  verify_status      text,                          -- what the register said, in its own words
  verified_at        timestamptz,
  doc_on_file        boolean not null default false,
  declared_at        timestamptz not null default now(),
  warned_days        int[] not null default '{}',   -- expiry warnings already sent, so each goes once
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (tradie_id, kind, state, number)
);
create index if not exists tradie_credentials_tradie_idx on tradie_credentials (tradie_id);
create index if not exists tradie_credentials_expiry_idx on tradie_credentials (expiry) where status in ('declared','verified');

-- Trades this tradie can't be sent right now because a credential covering them has lapsed. Maintained by
-- api/_lib/credentials.js; read by dispatch. The account itself stays 'active'.
alter table tradies add column if not exists paused_trades text[] not null default '{}';
alter table tradies add column if not exists paused_reason text;
alter table tradies add column if not exists activated_by  text;      -- 'auto' when the verified set passed on its own
alter table tradies add column if not exists gst_registered boolean;  -- from the ABR lookup, for their invoices
alter table tradies add column if not exists warranty_months int;
alter table tradies add column if not exists police_check_on date;

-- Arrival code: proof the tradie was at the door. Gates the RELEASE of the call-out payout, never its capture.
alter table jobs add column if not exists arrival_code        text;
alter table jobs add column if not exists arrival_verified_at timestamptz;
alter table jobs add column if not exists arrival_proof       text;   -- code | no_access_evidence | ops
alter table jobs add column if not exists arrival_tries       int not null default 0;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'tradie_credentials_touch') then
    create trigger tradie_credentials_touch before update on tradie_credentials for each row execute function touch_updated_at();
  end if;
end $$;
create index if not exists tradie_credentials_updated_idx on tradie_credentials (updated_at);

-- When a once-a-day job last ran. Serverless functions have no memory between calls, so the clock lives here.
create table if not exists housekeeping (
  id   text primary key,
  at   timestamptz not null default now(),
  note text
);

-- The onboarding call (6 Nov 2026). Still part of joining -- it is where the rep sets the tradie's fee card --
-- but not a gate in front of going live: tradies activate on their register checks and the call is chased after.
alter table tradies add column if not exists onboarding_booked_at timestamptz;
alter table tradies add column if not exists onboarding_call_at   timestamptz;
alter table tradies add column if not exists call_chased_at       timestamptz;
