/*
  Phone sign-in, built on our own database.

  Sign in is two calls:
    POST auth/start   { phone }         -> texts a 6-digit code
    POST auth/verify  { phone, code }   -> returns { token, user }

  The app then sends that token as "Authorization: Bearer <token>" on every call.
  The token is a JWT we sign ourselves with AUTH_SECRET; nobody else can mint one.

  What stops abuse:
    - Australian mobiles only, so there's no premium-rate number to pump.
    - At most 3 codes an hour per number, 10 an hour per IP, and 30 seconds between sends.
    - Codes are stored as a hash, expire in 10 minutes, and die after 5 wrong guesses.
    - Sending a new code cancels the old one, so only the latest text works.
    - Prepaid SMS credit is the backstop: when it runs out, sending stops.

  App store reviewers can't get our texts, so one sample account signs in with a fixed code while REVIEW_CODE is set: review.js.

  Env: AUTH_SECRET (32+ random characters). Everything else lives in sms.js.
*/
const crypto = require("crypto");
const db = require("./db");
const sms = require("./sms");
const review = require("./review");
const { fail, text, timingSafeEqual } = require("./http");

const CODE_MINUTES = 10;
const MAX_ATTEMPTS = 5;
const PER_PHONE_HOUR = 3;
const PER_IP_HOUR = 10;
const RESEND_SECONDS = 30;
const SESSION_DAYS = 60;

function secret() {
  const s = process.env.AUTH_SECRET;
  if (!s || s.length < 32) throw new Error("AUTH_SECRET is not set (needs 32+ characters)");
  return s;
}

function key() { return new TextEncoder().encode(secret()); }

// ---------------------------------------------------------------- session tokens
async function sessionToken(user) {
  const { SignJWT } = await import("jose");
  return new SignJWT({ phone: user.phone })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime(SESSION_DAYS + "d")
    .sign(key());
}

async function readToken(token) {
  const { jwtVerify } = await import("jose");
  // Pinning the algorithm matters: without it a token could claim "none".
  const { payload } = await jwtVerify(token, key(), { algorithms: ["HS256"] });
  return payload;
}

async function claimsFrom(req) {
  const h = req.headers.authorization || req.headers.Authorization || "";
  const token = String(h).replace(/^Bearer\s+/i, "");
  if (!token) return null;
  try { return await readToken(token); }
  catch (e) { fail(401, "sign_in", "Your sign-in has expired. Sign in again."); }
}

// Returns the users row, or null when there's no token and required is false.
async function currentUser(req, required = true) {
  const claims = await claimsFrom(req);
  if (!claims) { if (required) fail(401, "sign_in", "Sign in with your mobile to continue."); return null; }
  const u = await db.one("select * from users where id = $1", [claims.sub]);
  if (!u || (review.isPhone(u.phone) && !review.code())) fail(401, "sign_in", "Sign in with your mobile to continue.");
  return u;
}

// ---------------------------------------------------------------- phone numbers
// Australian mobiles only. Returns E.164, or null if it isn't one.
function e164(v) {
  const d = String(v || "").replace(/[^\d+]/g, "");
  if (/^\+614\d{8}$/.test(d)) return d;
  if (/^04\d{8}$/.test(d)) return "+61" + d.slice(1);
  if (/^614\d{8}$/.test(d)) return "+" + d;
  return null;
}

function clientIp(req) {
  const h = req.headers["x-forwarded-for"] || "";
  return text(String(h).split(",")[0].trim() || req.socket?.remoteAddress || "", 60);
}

function hash(code, phone) {
  return crypto.createHash("sha256").update(code + "|" + phone + "|" + secret()).digest("hex");
}

// ---------------------------------------------------------------- start
async function startSignIn(req, body) {
  const phone = e164(body.phone);
  if (!phone) fail(400, "bad_phone", "Enter an Australian mobile, like 0400 000 000.");
  const fixed = review.isPhone(phone) ? review.code() : null;
  if (review.isPhone(phone) && !fixed) fail(400, "bad_phone", "That number can't be used to sign in.");
  const ip = clientIp(req);

  const recent = await db.one(
    `select
       count(*) filter (where sent_at > now() - interval '1 hour')                      as phone_hour,
       count(*) filter (where sent_at > now() - make_interval(secs => $2))              as just_now
     from phone_codes where phone = $1`,
    [phone, RESEND_SECONDS]
  );
  if (Number(recent.just_now) > 0) fail(429, "slow_down", "Hang on a few seconds before asking for another code.");
  if (Number(recent.phone_hour) >= PER_PHONE_HOUR) fail(429, "too_many", "Too many codes for that number. Try again in an hour.");

  if (ip) {
    const byIp = await db.one(
      "select count(*)::int as n from phone_codes where ip = $1 and sent_at > now() - interval '1 hour'",
      [ip]
    );
    if (byIp.n >= PER_IP_HOUR) fail(429, "too_many", "Too many codes from this device. Try again in an hour.");
  }

  const code = fixed || String(crypto.randomInt(0, 1000000)).padStart(6, "0");

  await db.tx(async (t) => {
    // Only the newest code should work.
    await t.q("update phone_codes set used_at = now() where phone = $1 and used_at is null", [phone]);
    await t.q(
      `insert into phone_codes (phone, code_hash, ip, expires_at)
       values ($1, $2, $3, now() + make_interval(mins => $4))`,
      [phone, hash(code, phone), ip, CODE_MINUTES]
    );
    await t.q("delete from phone_codes where expires_at < now() - interval '2 days'");
  });

  if (fixed) return { sent: true };   // the reviewer has the code already; never text it or hand it back

  // With no provider configured (local dev and tests) hand the code back instead of texting it.
  if (!sms.configured()) {
    console.log("sms not configured; code for " + phone + " is " + code);
    return { sent: true, dev_code: code };
  }
  await sms.send(phone, code + " is your InaSec code. It expires in " + CODE_MINUTES + " minutes.");
  return { sent: true };
}

// ---------------------------------------------------------------- verify
async function verifySignIn(req, body) {
  const phone = e164(body.phone);
  const code = String(body.code || "").replace(/\D/g, "");
  if (!phone) fail(400, "bad_phone", "Enter an Australian mobile, like 0400 000 000.");
  if (code.length !== 6) fail(400, "bad_code", "The code is 6 digits.");

  const row = await db.one(
    "select * from phone_codes where phone = $1 and used_at is null order by sent_at desc limit 1",
    [phone]
  );
  if (!row) fail(400, "no_code", "Ask for a new code.");
  if (new Date(row.expires_at) < new Date()) fail(400, "code_expired", "That code has expired. Send a new one.");
  if (row.attempts >= MAX_ATTEMPTS) fail(429, "too_many", "Too many tries. Send a new code.");

  if (!timingSafeEqual(row.code_hash, hash(code, phone))) {
    const after = await db.one("update phone_codes set attempts = attempts + 1 where id = $1 returning attempts", [row.id]);
    if (after.attempts >= MAX_ATTEMPTS) fail(429, "too_many", "Too many tries. Send a new code.");
    fail(400, "bad_code", "That code isn't right. Check the text and try again.");
  }

  await db.q("update phone_codes set used_at = now() where id = $1", [row.id]);

  let user = await db.one("select * from users where phone = $1", [phone]);
  if (!user) user = await db.one("insert into users (phone) values ($1) returning *", [phone]);
  if (review.isPhone(phone)) await review.reset(user);

  return { token: await sessionToken(user), user: { id: user.id, phone: user.phone, first_name: user.first_name, role: user.role } };
}

module.exports = { currentUser, sessionToken, startSignIn, verifySignIn, e164 };
