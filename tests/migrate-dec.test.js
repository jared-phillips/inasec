/* Production already has the 31 Oct schema; the Dec 2026 block must arrive by itself the first time the new code runs. */
const test = require("node:test"); const assert = require("node:assert");
const { makeDb } = require("./helpers/harness");
test("an older database gets the Dec 2026 block on first use", async () => {
  const pool = await makeDb();
  // node-postgres runs a multi-statement string with no parameters as one simple query; PGlite needs exec for that.
  const query = pool.query;
  pool.query = (text, params) => (!params && /;\s*\S/.test(text) ? pool._pg.exec(text).then((r) => r[r.length - 1]) : query(text, params));
  const db = require("../api/_lib/db"); db.setPool(pool);
  for (const s of ["drop table territories cascade", "drop table promo_codes cascade", "alter table jobs drop column band", "alter table tradies drop column referral_code cascade"]) await pool.query(s);
  await db.migrate();
  const r = await pool.query("select to_regclass('public.territories') t, to_regclass('public.promo_codes') p");
  assert.ok(r.rows[0].t && r.rows[0].p, "tables back");
  await pool.query("select band from jobs limit 1"); await pool.query("select referral_code from tradies limit 1");
  await db.migrate();   // and running it again changes nothing
  await pool.end();
});
