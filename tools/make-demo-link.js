#!/usr/bin/env node
/*
  Make a personalised demo link for one tradie (adds them as a lead if they aren't one already).

    DATABASE_URL=... AUTH_SECRET=... node tools/make-demo-link.js \
      --business "Reyes Plumbing" --trade plumber --suburb Coogee --first Sam [--email a@b.com] [--abn 12345678901] [--source own_list]

  or, for a lead that already exists:   node tools/make-demo-link.js --lead <lead id>

  Prints the link. Use the same AUTH_SECRET as production, or the link won't open there.
  Trades: plumber, electrician, locksmith, glazier, roofer, flood (config.js).
*/
const db = require("../api/_lib/db");
const leads = require("../api/_lib/leads");

function args() {
  const a = {}, v = process.argv.slice(2);
  for (let i = 0; i < v.length; i++) if (v[i].startsWith("--")) a[v[i].slice(2)] = v[i + 1] && !v[i + 1].startsWith("--") ? v[++i] : true;
  return a;
}

(async () => {
  const a = args();
  let id = a.lead;
  if (!id) {
    if (!a.business || !a.trade) { console.error("Need --business and --trade (or --lead <id>). See the top of this file."); process.exit(1); }
    const r = await leads.upsertLead({ business_name: a.business, trade: a.trade, suburb: a.suburb, postcode: a.postcode, contact_name: a.first, email: a.email, phone: a.phone, abn: a.abn, source: a.source || "manual" });
    id = r.lead.id;
    console.error(r.created ? "Added lead " + id : "Already a lead: " + id);
  }
  const base = String(process.env.APP_URL || "https://inasec.com.au").replace(/\/$/, "");
  console.log(base + "/demo/" + (await leads.demoToken(id)));
  await db.getPool().end();
})().catch((e) => { console.error(e.message || e); process.exit(1); });
