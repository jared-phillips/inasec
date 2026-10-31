/* Small helpers shared by the API routes. */
class HttpError extends Error {
  constructor(status, code, message, data) { super(message || code); this.status = status; this.code = code; this.data = data; }
}
const fail = (status, code, message, data) => { throw new HttpError(status, code, message, data); };

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  if (req.body !== undefined && req.body !== null && typeof req.body === "object") return req.body;
  if (typeof req.body === "string" && /application\/x-www-form-urlencoded/i.test(String((req.headers || {})["content-type"] || ""))) return Object.fromEntries(new URLSearchParams(req.body));
  if (typeof req.body === "string") { try { return JSON.parse(req.body || "{}"); } catch (_) { fail(400, "bad_json"); } }
  const raw = await readRaw(req);
  if (!raw.length) return {};
  // SMS and voice providers post forms, not JSON.
  if (/application\/x-www-form-urlencoded/i.test(String((req.headers || {})["content-type"] || ""))) return Object.fromEntries(new URLSearchParams(raw.toString("utf8")));
  try { return JSON.parse(raw.toString("utf8")); } catch (_) { fail(400, "bad_json"); }
}

function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// Plain-text checks for anything a person types. Trims, caps length, and stops text becoming a sheet formula.
function text(v, max = 500) {
  if (v === undefined || v === null) return null;
  const s = String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max).replace(/^[=+\-@]+/, "");
  return s || null;
}

function timingSafeEqual(a, b) {
  const x = Buffer.from(String(a || "")), y = Buffer.from(String(b || ""));
  return x.length === y.length && x.length > 0 && require("crypto").timingSafeEqual(x, y);
}

module.exports = { HttpError, fail, send, readJson, readRaw, text, timingSafeEqual };
