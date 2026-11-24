/*
  /api/whatsapp — Meta WhatsApp Cloud API webhook for the ops agent (api/_lib/whatsapp.js).
  Its own function rather than a route in v1.js because the signature is checked against the raw body,
  and the v1 router parses the body before a route sees it. (Stripe's webhook is separate for the same reason.)

  GET  ?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…   Meta's subscription check
  POST                                                             messages, signed with X-Hub-Signature-256
*/
const { readRaw } = require("./_lib/http");
const wa = require("./_lib/whatsapp");

module.exports = async (req, res) => {
  const u = new URL(req.url, "http://x");
  if (req.method === "GET") {
    const ok = wa.verify(u.searchParams);
    res.statusCode = ok === null ? 403 : 200;
    res.setHeader("Content-Type", "text/plain");
    return res.end(ok === null ? "forbidden" : ok);
  }
  if (req.method !== "POST") { res.statusCode = 405; return res.end(); }
  let raw, body;
  try {
    raw = await readRaw(req);
    if (!wa.signatureOk(raw, req.headers["x-hub-signature-256"])) { res.statusCode = 401; return res.end("bad signature"); }
    body = JSON.parse(raw.toString("utf8") || "{}");
  } catch (e) { res.statusCode = 400; return res.end("bad request"); }
  try {
    // Answer, then reply. Duplicate deliveries are dropped by message id inside inbound(), so a retry from Meta
    // while Claude is still thinking can't make anything happen twice.
    await wa.inbound(body);
  } catch (e) { console.error("whatsapp webhook", e.message); }
  res.statusCode = 200;
  return res.end("ok");
};
