/*
  Phone sign-in with Google Identity Platform (Firebase Auth).
  The app signs in with an SMS code and sends the Firebase ID token as "Authorization: Bearer <token>".
  We check the token's signature against Google's public keys, then find or create the user by phone.

  Env: FIREBASE_PROJECT_ID (the Google Cloud / Firebase project ID).
*/
const db = require("./db");
const { fail } = require("./http");

const JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
let jwks = null;
let verifier = null; // tests swap this out

async function googleVerify(token) {
  const { jwtVerify, createRemoteJWKSet } = await import("jose");
  if (!jwks) jwks = createRemoteJWKSet(new URL(JWKS_URL));
  const pid = process.env.FIREBASE_PROJECT_ID;
  if (!pid) throw new Error("FIREBASE_PROJECT_ID is not set");
  const { payload } = await jwtVerify(token, jwks, { issuer: `https://securetoken.google.com/${pid}`, audience: pid });
  return payload;
}

function setVerifier(fn) { verifier = fn; }

async function claimsFrom(req) {
  const h = req.headers.authorization || req.headers.Authorization || "";
  const token = String(h).replace(/^Bearer\s+/i, "");
  if (!token) return null;
  try { return await (verifier || googleVerify)(token); }
  catch (e) { fail(401, "sign_in", "Your sign-in has expired. Sign in again."); }
}

// Returns the users row, or null when there's no token and required is false.
async function currentUser(req, required = true) {
  const claims = await claimsFrom(req);
  if (!claims) { if (required) fail(401, "sign_in", "Sign in with your mobile to continue."); return null; }
  const uid = claims.sub, phone = claims.phone_number;
  if (!uid || !phone) fail(401, "phone_required", "Sign in with your mobile number.");
  let u = await db.one("select * from users where firebase_uid = $1", [uid]);
  if (u) {
    if (u.phone !== phone) u = await db.one("update users set phone = $2 where id = $1 returning *", [u.id, phone]);
    return u;
  }
  // Same phone, new Firebase account (e.g. the user was re-created): move the login over.
  u = await db.one("update users set firebase_uid = $1 where phone = $2 returning *", [uid, phone]);
  if (u) return u;
  return db.one("insert into users (firebase_uid, phone) values ($1, $2) returning *", [uid, phone]);
}

module.exports = { currentUser, setVerifier };
