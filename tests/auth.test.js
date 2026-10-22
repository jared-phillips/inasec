/*
  Phone sign-in: the code itself, and the limits that stop someone burning our SMS credit.
  Runs against a real Postgres (PGlite) with a recording SMS sender. No network.
*/
const test = require("node:test");
const assert = require("node:assert");
const { makeDb, client } = require("./helpers/harness");

process.env.AUTH_SECRET = "test-secret-" + "a".repeat(32);

let api, db, pool, texts = [];
const codeOf = (phone) => {
  const last = [...texts].reverse().find((t) => t.to === phone);
  return last && (last.body.match(/\b(\d{6})\b/) || [])[1];
};
const start = (phone) => api("POST", "auth/start", { phone });
const verify = (phone, code) => api("POST", "auth/verify", { phone, code });

// Pretend the last code was sent a while ago, so the resend throttle doesn't get in the way.
const agePreviousCodes = (phone, interval = "10 minutes") =>
  db.q(`update phone_codes set sent_at = sent_at - interval '${interval}' where phone = $1`, [phone]);

test.before(async () => {
  pool = await makeDb();
  db = require("../api/_lib/db"); db.setPool(pool);
  require("../api/_lib/sms").setSender(async (to, body) => { texts.push({ to, body }); });
  api = client(require("../api/v1"));
});
test.after(async () => { await pool.end(); });

test("a code signs you in, and the same number is always the same account", async () => {
  const phone = "+61400000100";
  assert.strictEqual((await start(phone)).status, 200);
  const first = await verify(phone, codeOf(phone));
  assert.strictEqual(first.status, 200);
  assert.ok(first.body.token, "a session token comes back");
  assert.strictEqual(first.body.user.phone, phone);

  await agePreviousCodes(phone);
  await start(phone);
  const second = await verify(phone, codeOf(phone));
  assert.strictEqual(second.status, 200);
  assert.strictEqual(second.body.user.id, first.body.user.id, "signing in again doesn't make a second account");

  const n = await db.one("select count(*)::int as n from users where phone = $1", [phone]);
  assert.strictEqual(n.n, 1);
});

test("the code is never stored in plain text", async () => {
  const phone = "+61400000101";
  await start(phone);
  const code = codeOf(phone);
  const row = await db.one("select code_hash from phone_codes where phone = $1 order by sent_at desc limit 1", [phone]);
  assert.ok(row.code_hash && row.code_hash.length === 64, "stored as a sha256 hash");
  assert.ok(!row.code_hash.includes(code), "the digits aren't in there");
});

test("a wrong code is refused, and five wrong guesses kill it", async () => {
  const phone = "+61400000102";
  await start(phone);
  const right = codeOf(phone);
  const wrong = right === "000000" ? "111111" : "000000";

  for (let i = 0; i < 4; i++) {
    const r = await verify(phone, wrong);
    assert.strictEqual(r.status, 400, "guess " + (i + 1) + " refused");
    assert.strictEqual(r.body.error, "bad_code");
  }
  const fifth = await verify(phone, wrong);
  assert.strictEqual(fifth.status, 429, "the fifth wrong guess burns the code");

  const after = await verify(phone, right);
  assert.strictEqual(after.status, 429, "the right code no longer works either");
});

test("an expired code is refused", async () => {
  const phone = "+61400000103";
  await start(phone);
  const code = codeOf(phone);
  await db.q("update phone_codes set expires_at = now() - interval '1 minute' where phone = $1", [phone]);
  const r = await verify(phone, code);
  assert.strictEqual(r.status, 400);
  assert.strictEqual(r.body.error, "code_expired");
});

test("asking for a new code cancels the old one", async () => {
  const phone = "+61400000104";
  await start(phone);
  const older = codeOf(phone);
  await agePreviousCodes(phone, "1 minute");
  await start(phone);
  const newer = codeOf(phone);
  assert.notStrictEqual(older, newer, "a fresh code each time");

  const r = await verify(phone, older);
  assert.strictEqual(r.status, 400, "the old code is dead");
  assert.strictEqual((await verify(phone, newer)).status, 200, "the newest one works");
});

test("only Australian mobiles, however they're typed", async () => {
  for (const ok of ["0400 000 105", "+61400000105", "61400000105"]) {
    const r = await start(ok);
    assert.strictEqual(r.status, 200, ok + " should be accepted");
    await agePreviousCodes("+61400000105");
  }
  for (const bad of ["+14155550100", "02 9000 0000", "0400 000", "", "not a phone", "+6140000010"]) {
    const r = await start(bad);
    assert.strictEqual(r.status, 400, JSON.stringify(bad) + " should be refused");
    assert.strictEqual(r.body.error, "bad_phone");
  }
});

test("you can't hammer the send button, or burn credit on one number", async () => {
  const phone = "+61400000106";
  assert.strictEqual((await start(phone)).status, 200);

  const quick = await start(phone);
  assert.strictEqual(quick.status, 429, "a second send straight away is refused");
  assert.strictEqual(quick.body.error, "slow_down");

  // Three an hour is the cap. Age each send so only the hourly limit is in play.
  await agePreviousCodes(phone, "1 minute");
  assert.strictEqual((await start(phone)).status, 200, "second code");
  await agePreviousCodes(phone, "1 minute");
  assert.strictEqual((await start(phone)).status, 200, "third code");
  await agePreviousCodes(phone, "1 minute");

  const fourth = await start(phone);
  assert.strictEqual(fourth.status, 429, "the fourth in an hour is refused");
  assert.strictEqual(fourth.body.error, "too_many");

  // An hour later it's fine again.
  await agePreviousCodes(phone, "2 hours");
  assert.strictEqual((await start(phone)).status, 200, "allowed again after an hour");
});

test("a token signed with someone else's secret is refused", async () => {
  const phone = "+61400000107";
  await start(phone);
  const good = (await verify(phone, codeOf(phone))).body.token;
  assert.strictEqual((await api("GET", "jobs/current", null, good)).status, 200, "our own token works");

  const { SignJWT } = await import("jose");
  const forged = await new SignJWT({ phone })
    .setProtectedHeader({ alg: "HS256" }).setSubject("whoever").setIssuedAt().setExpirationTime("1d")
    .sign(new TextEncoder().encode("a-different-secret-" + "z".repeat(32)));

  const r = await api("GET", "jobs/current", null, forged);
  assert.strictEqual(r.status, 401, "a token we didn't sign is worthless");
});

test("no code, no sign-in", async () => {
  const r = await verify("+61400000108", "123456");
  assert.strictEqual(r.status, 400);
  assert.strictEqual(r.body.error, "no_code");
  assert.strictEqual((await api("GET", "jobs/current")).status, 401, "no token at all is refused");
});
