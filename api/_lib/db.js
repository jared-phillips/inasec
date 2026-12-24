/*
  Postgres access. Production: Neon (DATABASE_URL from the Vercel Neon integration).
  Tests: an in-process Postgres (PGlite) is injected with setPool().
  Neon and node-postgres return numeric columns as strings; use num() when doing maths.
*/
let pool = null;

function dbUrl() { return process.env.DATABASE_URL || process.env.POSTGRES_URL || ""; }

function makePool() {
  const url = dbUrl();
  if (!url) throw new Error("DATABASE_URL is not set");
  let p;
  if (/neon\.tech/.test(url)) {
    const { Pool, neonConfig } = require("@neondatabase/serverless");
    if (typeof WebSocket !== "undefined") neonConfig.webSocketConstructor = WebSocket;
    p = new Pool({ connectionString: url, max: 5 });
  } else {
    const { Pool } = require("pg");
    p = new Pool({ connectionString: url, max: 5 });
  }
  p.on("error", (e) => console.error("db pool error", e.message)); // idle connection dropped: don't crash
  return p;
}

function getPool() { return pool || (pool = makePool()); }
function setPool(p) { pool = p; ready = Promise.resolve(); }

// Small changes for databases created before a column existed. Safe to run on every cold start.
async function migrate() {
  const pool = getPool();
  const has = await pool.query("select 1 from information_schema.columns where table_name = 'stripe_events' and column_name = 'processed_at'");
  if (!has.rows.length) {
    await pool.query("alter table stripe_events add column if not exists processed_at timestamptz");
    await pool.query("update stripe_events set processed_at = created_at where processed_at is null"); // everything logged so far was handled
  }
  // Sample jobs are flagged so they can be removed in one go. Cheap and idempotent.
  await pool.query("alter table jobs add column if not exists demo boolean not null default false");
  // Same table as in api/_lib/schema.sql, for databases created before it existed.
  await pool.query(`create table if not exists doc_refs (
    user_id uuid primary key references users(id) on delete cascade, ref uuid not null unique default gen_random_uuid(),
    links_issued int not null default 0, created_at timestamptz not null default now())`);
  await pool.query(`create table if not exists push_devices (
    token text primary key, user_id uuid not null references users(id) on delete cascade,
    platform text not null check (platform in ('ios','android')),
    created_at timestamptz not null default now(), last_seen_at timestamptz not null default now())`);
  await pool.query("create index if not exists push_devices_user_idx on push_devices (user_id)");
  // Live location. See api/_lib/schema.sql for why only one row per job is kept.
  for (const col of ["lat double precision", "lng double precision", "geocoded_at timestamptz",
    "arrived_lat double precision", "arrived_lng double precision", "arrived_accuracy_m int"]) {
    await pool.query("alter table jobs add column if not exists " + col);
  }
  await pool.query(`create table if not exists job_tracking (
    job_id text primary key references jobs(id) on delete cascade,
    tradie_id text not null references tradies(id),
    lat double precision not null, lng double precision not null,
    accuracy_m int, heading int, away_m int, eta_min int,
    at timestamptz not null default now())`);
  // 31 Oct 2026: fee cards, masked messages and calls, can't-get-in evidence, weather alerts. Everything from the
  // marker to the end of schema.sql is "if not exists", so a database that predates it gets that block once.
  const has31 = await pool.query("select to_regclass('public.weather_alerts') as t");
  if (!(has31.rows[0] && has31.rows[0].t)) {
    const fs = require("fs"), path = require("path");
    const file = [path.join(__dirname, "schema.sql"), path.join(process.cwd(), "api/_lib/schema.sql")].find((f) => fs.existsSync(f));
    const sql = fs.readFileSync(file, "utf8"), at = sql.indexOf(MARK_31OCT);
    if (at > -1) await pool.query(sql.slice(at));
  }
  // 20 Dec 2026: band pricing, territories, promo codes, referrals, review replies. Same pattern: the block from its
  // marker to the end is all "if not exists", applied once to a database that doesn't have territories yet.
  const has20 = await pool.query("select to_regclass('public.territories') as t");
  if (!(has20.rows[0] && has20.rows[0].t)) {
    const fs = require("fs"), path = require("path");
    const file = [path.join(__dirname, "schema.sql"), path.join(process.cwd(), "api/_lib/schema.sql")].find((f) => fs.existsSync(f));
    const sql = fs.readFileSync(file, "utf8"), at = sql.indexOf(MARK_20DEC);
    if (at > -1) await pool.query(sql.slice(at));
  }
}
const MARK_31OCT = "-- ---------------------------------------------------------------- fee cards (31 Oct 2026)";
const MARK_20DEC = "-- ---------------------------------------------------------------- Base44 alignment (Dec 2026)";

// First use on a fresh database: create the tables from api/_lib/schema.sql (every statement is "if not exists").
let ready = null;
function ensureSchema() {
  if (ready) return ready;
  ready = (async () => {
    const r = await getPool().query("select to_regclass('public.tradie_drafts') as t");
    if (r.rows[0] && r.rows[0].t) { await migrate(); return; }
    const fs = require("fs"), path = require("path");
    const file = [path.join(__dirname, "schema.sql"), path.join(process.cwd(), "api/_lib/schema.sql")].find((f) => fs.existsSync(f));
    const client = await getPool().connect();
    try { await client.query(fs.readFileSync(file, "utf8")); console.log("schema created"); } finally { client.release(); }
  })().catch((e) => { ready = null; throw e; });
  return ready;
}

const wrap = (runner) => ({
  q: async (text, params) => (await runner.query(text, params)).rows,
  one: async (text, params) => (await runner.query(text, params)).rows[0] || null,
});

const q = async (text, params) => { await ensureSchema(); return wrap(getPool()).q(text, params); };
const one = async (text, params) => { await ensureSchema(); return wrap(getPool()).one(text, params); };

// Runs fn inside a transaction. fn receives { q, one } bound to the same connection.
async function tx(fn) {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const out = await fn(wrap(client));
    await client.query("commit");
    return out;
  } catch (e) {
    try { await client.query("rollback"); } catch (_) {}
    throw e;
  } finally {
    client.release();
  }
}

const num = (v) => (v === null || v === undefined ? null : Number(v));

module.exports = { q, one, tx, num, setPool, getPool, ensureSchema, migrate, dbUrl };
