/* Applies api/_lib/schema.sql to DATABASE_URL. Usage: DATABASE_URL=postgres://... node db/migrate.js */
const fs = require("fs"), path = require("path");
(async () => {
  const db = require("../api/_lib/db");
  const sql = fs.readFileSync(path.join(__dirname, "..", "api", "_lib", "schema.sql"), "utf8");
  const client = await db.getPool().connect();
  try { await client.query(sql); console.log("Schema applied."); }
  finally { client.release(); await db.getPool().end(); }
})().catch((e) => { console.error(e.message); process.exit(1); });
