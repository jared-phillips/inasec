/*
  Postgres access. Production: Neon (DATABASE_URL from the Vercel Neon integration).
  Tests: an in-process Postgres (PGlite) is injected with setPool().
  Neon and node-postgres return numeric columns as strings; use num() when doing maths.
*/
let pool = null;

function makePool() {
  const url = process.env.DATABASE_URL;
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
function setPool(p) { pool = p; }

const wrap = (runner) => ({
  q: async (text, params) => (await runner.query(text, params)).rows,
  one: async (text, params) => (await runner.query(text, params)).rows[0] || null,
});

const q = (text, params) => wrap(getPool()).q(text, params);
const one = (text, params) => wrap(getPool()).one(text, params);

// Runs fn inside a transaction. fn receives { q, one } bound to the same connection.
async function tx(fn) {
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

module.exports = { q, one, tx, num, setPool, getPool };
