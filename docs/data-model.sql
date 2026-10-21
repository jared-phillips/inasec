-- SUPERSEDED 22 Oct 2026 by db/schema.sql (the production schema on Neon). Kept for history.
-- Tradetap core schema (Supabase / Postgres).
-- Live tracking needs realtime + row-level security, which is why jobs live here rather than Airtable.
-- Airtable can mirror tradies/jobs for ops views via a Make scenario.

create type job_status as enum (
  'requested','dispatching','accepted','en_route','arrived','quoted','approved',
  'in_progress','completed','paid','cancelled','no_tradie','assessed_only'
);
create type tradie_status as enum ('applied','verifying','approved','suspended','offboarded');

create table customers (
  id uuid primary key default gen_random_uuid(),
  first_name text, mobile text not null, email text,
  stripe_customer_id text,
  created_at timestamptz default now()
);

create table tradies (
  id uuid primary key default gen_random_uuid(),
  first_name text not null, last_name text not null, mobile text not null, email text not null,
  business_name text, abn char(11) not null,
  trades text[] not null,                       -- matches TT_CONFIG.trades[].id
  base_postcode char(4) not null, radius_km int default 12,
  availability text[], vehicle text,
  status tradie_status default 'applied',
  online boolean default false,
  rating numeric(2,1), jobs_completed int default 0, acceptance_rate numeric(4,3),
  stripe_account_id text,                       -- Stripe Connect Express
  saas_free_until date,                         -- founding tradies: 12 months free
  created_at timestamptz default now()
);

create table tradie_compliance (
  tradie_id uuid references tradies(id) on delete cascade,
  kind text check (kind in ('licence','insurance','id','police_check','abn')),
  reference text, expires_on date,
  file_url text, verified_at timestamptz, verified_by text,
  primary key (tradie_id, kind)
);

create table jobs (
  id text primary key,                          -- e.g. TT-7K2QF (short, readable on SMS)
  customer_id uuid references customers(id),
  tradie_id uuid references tradies(id),
  trade text not null, issue text not null, description text, photos text[],
  urgency text check (urgency in ('asap','today','schedule')) default 'asap',
  address text not null, lat double precision, lng double precision, access_notes text,
  status job_status default 'requested',
  call_out_fee numeric(8,2) not null, booking_fee numeric(8,2) not null,
  stripe_payment_intent text,                   -- pre-auth hold at booking
  eta_min int, accepted_at timestamptz, arrived_at timestamptz, completed_at timestamptz,
  created_at timestamptz default now()
);

create table job_events (                       -- timeline + audit; every status change lands here
  id bigint generated always as identity primary key,
  job_id text references jobs(id) on delete cascade,
  status text not null, actor text check (actor in ('customer','tradie','system','ops')),
  payload jsonb, created_at timestamptz default now()
);

create table job_offers (                       -- broadcast dispatch: one row per tradie offered
  job_id text references jobs(id) on delete cascade,
  tradie_id uuid references tradies(id),
  offered_at timestamptz default now(), expires_at timestamptz,
  response text check (response in ('accepted','passed','expired','lost')),
  distance_km numeric(5,2), drive_min int,
  primary key (job_id, tradie_id)
);

create table tradie_locations (                 -- realtime channel the customer map subscribes to
  tradie_id uuid references tradies(id) on delete cascade,
  job_id text references jobs(id),
  lat double precision not null, lng double precision not null, heading int,
  recorded_at timestamptz default now()
);
create index on tradie_locations (job_id, recorded_at desc);

create table quotes (
  id uuid primary key default gen_random_uuid(),
  job_id text references jobs(id) on delete cascade,
  items jsonb not null,                         -- [{desc, kind, amount}]
  total numeric(10,2) not null, est_duration_min int, warranty_days int default 90,
  status text check (status in ('sent','approved','declined')) default 'sent',
  sent_at timestamptz default now(), decided_at timestamptz
);

create table reviews (
  job_id text references jobs(id) on delete cascade,
  from_role text check (from_role in ('customer','tradie')),
  stars int check (stars between 1 and 5), comment text,
  created_at timestamptz default now(),
  primary key (job_id, from_role)
);

create table waitlist (
  id bigint generated always as identity primary key,
  postcode char(4), trade text, mobile text, email text, created_at timestamptz default now()
);

-- Realtime: customers subscribe to their job row + tradie_locations filtered by job_id.
alter publication supabase_realtime add table jobs, job_events, tradie_locations, quotes;

-- RLS sketch (fill in with auth.uid() mapping once auth is chosen):
alter table jobs enable row level security;
alter table tradie_locations enable row level security;
alter table quotes enable row level security;
