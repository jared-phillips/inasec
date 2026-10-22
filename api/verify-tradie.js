/*
  POST /api/verify-tradie   { abn, licence_number }
  Checks an ABN with the Australian Business Register and a contractor licence with the
  NSW Fair Trading Trades Register, then returns a simple pass/fail for each.

  Called by: apply.html straight after submit, and the Make scenario "TT | Tradie Onboarding"
  (which writes the result to the Ops sheet). Also call it when a tradie sends an offer, to re-check
  the licence number they attach to the job.

  Environment variables (Vercel > Settings > Environment Variables):
    ABR_GUID            Free GUID from https://abr.business.gov.au/Tools/WebServices
    NSW_API_KEY         From api.nsw.gov.au, "Trades API" product (app key)
    NSW_API_SECRET      App secret for the same app
    ALLOWED_ORIGIN      e.g. https://wizzrepairs.com (CORS for the Webflow site)

  NSW endpoints (from the Trades API swagger spec, product 25):
    GET https://api.onegov.nsw.gov.au/oauth/client_credential/accesstoken?grant_type=client_credentials
        Authorization: Basic base64(key:secret)                -> { access_token, expires_in }
    GET https://api.onegov.nsw.gov.au/tradesregister/v1/verify?licenceNumber=...
        Authorization: Bearer <token>, apikey: <key>           -> list of matching licences
    GET https://api.onegov.nsw.gov.au/tradesregister/v1/details?licenceid=...  -> full licence record
  Response field names aren't documented on the product page. This code reads them defensively
  and returns `raw` so you can confirm the shape on the first live call (trial: 5 calls/minute).
*/

let tokenCache = { value: null, expires: 0 };

async function nswToken() {
  if (tokenCache.value && Date.now() < tokenCache.expires) return tokenCache.value;
  const basic = Buffer.from(`${process.env.NSW_API_KEY}:${process.env.NSW_API_SECRET}`).toString("base64");
  const r = await fetch("https://api.onegov.nsw.gov.au/oauth/client_credential/accesstoken?grant_type=client_credentials", {
    headers: { Authorization: `Basic ${basic}` }
  });
  if (!r.ok) throw new Error(`NSW token request failed (${r.status})`);
  const j = await r.json();
  tokenCache = { value: j.access_token, expires: Date.now() + (Number(j.expires_in || 3600) - 300) * 1000 };
  return tokenCache.value;
}

async function checkLicence(licenceNumber) {
  const token = await nswToken();
  const headers = { Authorization: `Bearer ${token}`, apikey: process.env.NSW_API_KEY };
  const r = await fetch(`https://api.onegov.nsw.gov.au/tradesregister/v1/verify?licenceNumber=${encodeURIComponent(licenceNumber)}`, { headers });
  if (!r.ok) throw new Error(`NSW verify failed (${r.status})`);
  const raw = await r.json();
  const list = Array.isArray(raw) ? raw : (raw.results || raw.licences || raw.data || []);
  // Exact match only. Never fall back to the first result: it could be a different person's licence.
  const norm = (s) => String(s || "").replace(/\s+/g, "").toUpperCase();
  const match = list.find((l) => norm(l.licenceNumber || l.LicenceNumber) === norm(licenceNumber));
  if (!match) return { ok: false, status: "Not found", raw };
  const status = match.status || match.licenceStatus || match.Status || "";
  const expiry = match.expiryDate || match.ExpiryDate || null;
  const classes = match.classes || match.licenceClasses || match.categories || [];
  const current = /current|active/i.test(status) && (!expiry || new Date(expiry) > new Date());
  return { ok: current, status: status || "Unknown", expiry, classes, name: match.licensee || match.licenceName || match.name || null, licence_id: match.licenceID || match.licenceId || null, raw };
}

async function checkAbn(abn) {
  const clean = String(abn).replace(/\s/g, "");
  if (!/^\d{11}$/.test(clean)) return { ok: false, status: "Invalid format" };
  const r = await fetch(`https://abr.business.gov.au/json/AbnDetails.aspx?abn=${clean}&callback=cb&guid=${process.env.ABR_GUID}`);
  const text = await r.text();
  const j = JSON.parse(text.replace(/^cb\(/, "").replace(/\)\s*;?\s*$/, ""));  // ABR returns JSONP
  if (j.Message) return { ok: false, status: j.Message };
  return { ok: j.AbnStatus === "Active", status: j.AbnStatus, name: j.EntityName, business_names: j.BusinessName || [], gst: !!j.Gst, state: j.AddressState, postcode: j.AddressPostcode };
}

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", process.env.ALLOWED_ORIGIN || "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });

  const { abn, licence_number } = req.body || {};
  if (!abn || !licence_number) return res.status(400).json({ error: "Send abn and licence_number" });

  const [abnRes, licRes] = await Promise.allSettled([checkAbn(abn), checkLicence(licence_number)]);
  const out = {
    abn: abnRes.status === "fulfilled" ? abnRes.value : { ok: false, status: "Lookup failed", error: abnRes.reason.message },
    licence: licRes.status === "fulfilled" ? licRes.value : { ok: false, status: "Lookup failed", error: licRes.reason.message },
    checked_at: new Date().toISOString()
  };
  out.verified = out.abn.ok && out.licence.ok;
  // Names should roughly match; flag for the onboarding call rather than auto-reject.
  out.needs_review = !out.verified || (out.abn.name && out.licence.name && !out.abn.name.toLowerCase().includes(String(out.licence.name).split(" ").pop().toLowerCase()));
  res.status(200).json(out);
};

module.exports.checkAbn = checkAbn;
module.exports.checkLicence = checkLicence;
