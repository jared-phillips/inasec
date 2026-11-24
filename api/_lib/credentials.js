/*
  Credentials: what we hold on a tradie, what we checked ourselves, and what that lets them work on.

  Three jobs live here.

  1. VERIFIED vs DECLARED. A credential we checked against a register (ABN, NSW licence) or that a payments
     provider checked (Stripe's identity check) is *verified*. A credential the tradie typed in and gave us a
     document for is *declared*. The two never share a word in front of a customer, and the rules for which is
     which live in assets/js/config.js, not here.

  2. AUTO-ACTIVATION. The moment the verified set passes, the profile goes live: status 'active',
     activated_by 'auto', free-SaaS clock started, a push to say so. Nobody approves anything. When a register
     can't be reached -- no ABR_GUID or NSW_API_KEY, or a state we hold no key for -- the application falls to
     manual review exactly as it did before, because auto-activation never guesses.

  3. EXPIRY PAUSES TRADES, NOT ACCOUNTS. Each credential covers certain trades (config credentials[].covers).
     When it lapses, those trades come out of dispatch and the rest keep running: a sparky whose ARCtick ran
     out still takes switchboard jobs. The account stays open, the tradie fixes it themselves in the app, and
     we are never in the position of having sent a licensed job to someone whose licence had expired.

  Stripe's identity check is required to be dispatched, but it is not a trade pause: dispatch already requires
  payouts_enabled, and the ops alert for an approved tradie stuck on Stripe onboarding (api/_lib/jobs.js
  blockedTradies) says that in plainer words than a pause ever could.
*/
const db = require("./db");
const R = require("./rules");
const push = require("./push");
const { fail, text } = require("./http");
const { event } = require("./events");

const today = () => new Date().toISOString().slice(0, 10);
const DAY = 86400000;

// Every credential kind we hold, from config.
const kinds = () => R.C().credentials || [];
const rule = (kind) => kinds().find((c) => c.kind === kind) || null;
const isDeclared = (c) => c.how === "declared";

// Does this credential cover that trade?
function coversTrade(c, trade) {
  return c.covers === "all" || (Array.isArray(c.covers) && c.covers.includes(trade));
}

// Credential kinds that have to be current before we send this trade. Stripe is left out on purpose
// (see the note at the top): it gates dispatch through payouts_enabled, not through a trade pause.
function gatingKinds(trade, tradie) {
  return kinds().filter((c) => c.required && c.how !== "stripe" && coversTrade(c, trade) && applies(c, tradie)).map((c) => c.kind);
}

// Workers comp is only asked of a tradie who has staff. Nothing else is conditional.
function applies(c, tradie) {
  if (c.teamOnly) return !!(tradie && tradie.team_size && !/just me/i.test(tradie.team_size));
  return true;
}

/*
  One date, as YYYY-MM-DD.

  A Postgres `date` column arrives as a JavaScript Date, whose toString is "Sat Dec 10 2027 ...", so slicing
  the first ten characters off it gives nonsense -- and nonsense here means a current certificate read as
  expired and a tradie wrongly taken off work. The offset shift keeps the calendar day the database meant
  rather than the UTC one.
*/
function ymd(v) {
  if (!v) return null;
  if (v instanceof Date) return new Date(v.getTime() - v.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

function parseDate(v) {
  if (!v) return null;
  const s = String(v).trim();
  let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? s.slice(0, 10) : null;
}

const daysLeft = (expiry) => (expiry ? Math.floor((new Date(ymd(expiry) + "T23:59:59Z").getTime() - Date.now()) / DAY) : null);

/*
  Is one credential row current right now?

  A police check doesn't expire on a date, it just gets old: vetting.policeCheckMonths after it was issued it
  stops counting. Everything else goes by its expiry date, and a row with no date at all (an ABN, a warranty)
  is current as long as it hasn't failed.
*/
function current(row) {
  if (!row || ["failed", "removed"].includes(row.status)) return false;
  const C = R.C();
  if (row.kind === "police_check" && row.issued_on) {
    const months = Number((C.vetting || {}).policeCheckMonths || 36);
    return new Date(ymd(row.issued_on) + "T00:00:00Z").getTime() + months * 30.4375 * DAY > Date.now();
  }
  if (!row.expiry) return true;
  const grace = Number((C.vetting || {}).expiredGraceDays || 0);
  return daysLeft(row.expiry) + grace >= 0;
}

async function rows(tradieId, runner = db) {
  return runner.q("select * from tradie_credentials where tradie_id = $1 and status <> 'removed' order by kind, state nulls first, expiry desc nulls last", [tradieId]);
}

// The best row we hold for a kind: a current one if there is one, otherwise the one that lapsed most recently.
function best(list, kind) {
  const mine = list.filter((r) => r.kind === kind);
  return mine.find((r) => current(r) && r.status === "verified") || mine.find((r) => current(r)) || mine[0] || null;
}

/*
  What the apps and the Ops sheet see: one entry per credential kind this tradie needs or holds, with the
  plain-language state of it. `held` is deliberately separate from `verified`: a tradie who has given us a
  certificate of currency has declared it, and we don't dress that up.
*/
async function summary(tradie, runner = db) {
  const list = await rows(tradie.id, runner);
  const trades = tradie.trades || [];
  const needed = new Set();
  trades.forEach((t) => gatingKinds(t, tradie).forEach((k) => needed.add(k)));
  return kinds().filter((c) => applies(c, tradie)).map((c) => {
    const row = best(list, c.kind);
    const ok = !!row && current(row);
    const left = row ? daysLeft(row.expiry) : null;
    return {
      kind: c.kind, label: c.label, how: c.how, declared: c.how === "declared",
      required: needed.has(c.kind), covers: c.covers, note: c.note || null,
      held: !!row, current: ok, verified: !!row && row.status === "verified",
      number: row ? row.number : null, state: row ? row.state : null, issuer: row ? row.issuer : null,
      detail: row ? row.detail : null, expiry: ymd(row && row.expiry), issued_on: ymd(row && row.issued_on),
      days_left: left, expiring: ok && left !== null && left <= Math.max(...((R.C().vetting || {}).warnDays || [30])),
      doc_on_file: !!(row && row.doc_on_file), verify_status: row ? row.verify_status : null,
    };
  });
}

/*
  Save one credential, from the tradie's own app. This is the whole of self-serve compliance: a certificate
  that expires tonight is fixed by the person it belongs to, at 9pm, without finding anyone at our end.
*/
async function save(tradie, b) {
  const c = rule(b.kind);
  if (!c) fail(400, "bad_kind", "We don't hold that kind of credential.");
  const state = b.state ? String(b.state).toUpperCase().slice(0, 3) : null;
  if (c.states && state && !c.states[state]) fail(400, "bad_state", "We don't cover licences from there yet.");
  const expiry = parseDate(b.expiry);
  if (c.expires && !expiry && c.kind !== "police_check") fail(400, "need_expiry", "Add the expiry date.");
  const issued = parseDate(b.issued_on);
  if (c.kind === "police_check" && !issued) fail(400, "need_issued", "Add the date the check was issued.");
  if (expiry && new Date(expiry).getTime() < Date.now() - DAY) fail(400, "already_expired", "That date has already passed. Check it, or upload the new certificate.");
  const number = text(b.number, 60);
  if (["licence", "arctick"].includes(c.kind) && !number) fail(400, "need_number", "Add the licence number.");

  const row = await db.one(`insert into tradie_credentials (tradie_id, kind, state, number, issuer, detail, expiry, issued_on, status, doc_on_file)
      values ($1, $2, $3, $4, $5, $6, $7, $8, 'declared', $9)
    on conflict (tradie_id, kind, state, number) do update
      set issuer = excluded.issuer, detail = excluded.detail, expiry = excluded.expiry, issued_on = excluded.issued_on,
          status = case when tradie_credentials.status in ('expired','failed') then 'declared' else tradie_credentials.status end,
          doc_on_file = tradie_credentials.doc_on_file or excluded.doc_on_file,
          warned_days = '{}', declared_at = now()
    returning *`,
    [tradie.id, c.kind, state, number, text(b.issuer, 120), text(b.detail, 120), expiry, issued, !!b.doc_on_file]);

  // A licence is worth re-checking against the register the moment it changes: that is the difference between
  // a verified badge and a typed-in number, and it is the one the customer is shown.
  if (c.how === "register" && c.api !== false) await verifyRow(tradie, row).catch((e) => console.error("verify", c.kind, e.message));
  await event(db, null, "credential_saved", "tradie", { tradie_id: tradie.id, kind: c.kind, state, expiry }, { tradie_id: tradie.id });
  const r = await assess(tradie.id);
  return { ok: true, credential: r.summary.find((s) => s.kind === c.kind) || null, status: r.status, paused_trades: r.paused_trades };
}

async function remove(tradie, id) {
  const row = await db.one("update tradie_credentials set status = 'removed' where id = $1 and tradie_id = $2 returning *", [id, tradie.id]);
  if (!row) fail(404, "not_found", "We don't have that one.");
  await assess(tradie.id);
  return { ok: true };
}

// A document landed in private storage for this kind: record that we hold it.
async function docOnFile(tradieId, kind) {
  await db.q("update tradie_credentials set doc_on_file = true where tradie_id = $1 and kind = $2 and status <> 'removed'", [tradieId, kind]);
}

/*
  Check one row against its register and write back what the register said, in the register's own words.
  Verification is the only thing that can set status 'verified'; nothing a tradie types ever does.
*/
async function verifyRow(tradie, row) {
  const c = rule(row.kind);
  if (!c || c.how !== "register") return row;
  if (!process.env.ABR_GUID || !process.env.NSW_API_KEY) return row;              // no keys: manual review, as before
  if (row.kind === "licence" && row.state && row.state !== "NSW") return row;     // only NSW has an API we hold
  const { checkAbn, checkLicence } = require("../verify-tradie");
  let res;
  try {
    res = row.kind === "abn" ? await checkAbn(row.number || tradie.abn) : await checkLicence(row.number || "");
  } catch (e) {
    return db.one("update tradie_credentials set verify_status = $2 where id = $1 returning *", [row.id, "Lookup failed"]);
  }
  const expiry = res.expiry ? String(res.expiry).slice(0, 10) : null;
  const out = await db.one(`update tradie_credentials set status = $2, verify_status = $3, verified_at = now(),
      expiry = coalesce($4, expiry), issuer = coalesce(issuer, $5), detail = coalesce($6, detail) where id = $1 returning *`,
    [row.id, res.ok ? "verified" : "failed", String(res.status || "").slice(0, 120), expiry,
      row.kind === "licence" ? "NSW Fair Trading" : "Australian Business Register",
      row.kind === "licence" && res.classes && res.classes.length ? [].concat(res.classes).join(", ").slice(0, 120) : null]);
  if (row.kind === "abn") {
    await db.q("update tradies set abn_status = $2, abn_entity_name = coalesce($3, abn_entity_name), gst_registered = $4 where id = $1",
      [tradie.id, String(res.status || "").slice(0, 120), res.name || null, res.gst === undefined ? null : !!res.gst]);
  } else {
    await db.q("update tradies set licence_status = $2 where id = $1", [tradie.id, String(res.status || "").slice(0, 120)]);
  }
  return out;
}

// Check everything we can check. Called when an application comes in, and from the daily tick.
async function verifyAll(tradie) {
  const list = await rows(tradie.id);
  for (const row of list.filter((r) => rule(r.kind) && rule(r.kind).how === "register")) {
    await verifyRow(tradie, row).catch((e) => console.error("verify", row.kind, e.message));
  }
  return rows(tradie.id);
}

/*
  Turn an application into credential rows. The form collects a licence, public liability, workers comp (if
  they have staff), a police check and a warranty; each becomes a row so that from here on there is one way to
  hold a credential and one way to renew it.
*/
async function fromApplication(tradie, b = {}) {
  const made = [];
  const add = async (kind, fields) => {
    const c = rule(kind);
    if (!c || !applies(c, tradie)) return;
    const row = await db.one(`insert into tradie_credentials (tradie_id, kind, state, number, issuer, detail, expiry, issued_on, status)
        values ($1, $2, $3, $4, $5, $6, $7, $8, 'declared')
      on conflict (tradie_id, kind, state, number) do update set issuer = excluded.issuer, detail = excluded.detail,
        expiry = excluded.expiry, issued_on = excluded.issued_on returning *`,
      [tradie.id, kind, fields.state || null, fields.number || null, fields.issuer || null, fields.detail || null,
        parseDate(fields.expiry), parseDate(fields.issued_on)]);
    made.push(row);
  };
  await add("abn", { number: tradie.abn, issuer: "Australian Business Register" });
  if (tradie.licence_number) {
    await add("licence", { state: (b.licence_state || "NSW").toUpperCase(), number: tradie.licence_number,
      issuer: ((rule("licence") || {}).states || {})[(b.licence_state || "NSW").toUpperCase()] ? ((rule("licence").states[(b.licence_state || "NSW").toUpperCase()]) || {}).body : null,
      detail: tradie.licence_type, expiry: tradie.licence_expiry });
  }
  if (b.arctick_number) await add("arctick", { number: b.arctick_number, issuer: "Australian Refrigeration Council", expiry: b.arctick_expiry });
  if (tradie.insurer || tradie.insurance_expiry) await add("public_liability", { issuer: tradie.insurer, detail: tradie.insurance_cover, expiry: tradie.insurance_expiry });
  if (tradie.wc_policy || tradie.wc_expiry) await add("workers_comp", { number: tradie.wc_policy, expiry: tradie.wc_expiry });
  if (b.police_check_on) await add("police_check", { issued_on: b.police_check_on });
  if (b.warranty_months) await add("warranty", { detail: String(parseInt(b.warranty_months, 10) || 0) + " months" });
  return made;
}

/*
  Recompute everything that depends on credentials, and activate the profile if the verified set has passed.

  Called after an application, after any credential is saved, after Stripe reports back, and from the daily
  tick. Cheap, idempotent, and the only place that writes paused_trades or flips a tradie to 'active' on its
  own -- so there is exactly one answer to "why can this tradie not be sent plumbing work".
*/
async function assess(tradieId) {
  const C = R.C();
  const t = await db.one("select * from tradies where id = $1", [tradieId]);
  if (!t) fail(404, "not_found");
  let list = await rows(tradieId);
  /*
    Tradies who joined before credentials existed have their licence and insurance in the old single columns on
    `tradies` and no rows here. Without this they would look like a tradie holding nothing at all, and the
    first assessment would pause every trade they work -- the whole active roster, in one tick. So the rows are
    built from what we already hold, once, the first time anyone looks.
  */
  if (!list.length && (t.abn || t.licence_number || t.insurer)) {
    await fromApplication(t, {});
    list = await rows(tradieId);
  }

  // Anything that has lapsed gets marked as such, so the Ops sheet and the tradie's app agree on the word.
  for (const row of list) {
    if (!current(row) && ["declared", "verified"].includes(row.status)) {
      await db.q("update tradie_credentials set status = 'expired' where id = $1", [row.id]);
      row.status = "expired";
      await event(db, null, "credential_expired", "system", { tradie_id: t.id, kind: row.kind, expiry: row.expiry }, { tradie_id: t.id, alert: true });
    }
  }

  // Which of their trades are paused, and the first reason a human would give for it.
  const paused = [], why = [];
  for (const trade of t.trades || []) {
    const missing = gatingKinds(trade, t).filter((k) => { const r = best(list, k); return !(r && current(r)); });
    if (missing.length) {
      paused.push(trade);
      missing.forEach((k) => { const r = rule(k); if (r && !why.includes(r.label)) why.push(r.label); });
    }
  }
  const reason = paused.length ? why.join(" and ") + (why.length === 1 ? " is" : " are") + " out of date or missing" : null;

  // The verified set: what we check ourselves, for the trades they actually work. Declared credentials are
  // required to be dispatched but never hold up activation -- the tradie gave us those on the form.
  const needVerified = kinds().filter((c) => c.how === "register" && c.api !== false && c.required &&
    (c.covers === "all" || (t.trades || []).some((x) => coversTrade(c, x))));
  const verifiedSet = needVerified.map((c) => { const r = best(list, c.kind); return { kind: c.kind, ok: !!(r && r.status === "verified" && current(r)) }; });
  const verified = verifiedSet.length > 0 && verifiedSet.every((v) => v.ok);

  let status = t.status;
  /*
    The onboarding call still happens, but it doesn't stand in front of activation: a tradie goes live on
    their register checks and the rep catches them afterwards to set their fee card (api/_lib/ops.js
    chaseCalls). Set vetting.callRequired to true to put the call back in front of going live, in which case
    activation waits for ops to record it from the sheet.
  */
  const autoOn = (C.vetting || {}).autoActivate !== false &&
    (!(C.vetting || {}).callRequired || !!t.onboarding_call_at);
  if (autoOn && verified && ["applied", "verifying"].includes(t.status)) {
    const done = await db.one(`update tradies set status = 'active', verified = true, needs_review = false,
        approved_at = coalesce(approved_at, now()), activated_by = coalesce(activated_by, 'auto'),
        saas_free_until = coalesce(saas_free_until, (now() + make_interval(months => $2))::date)
      where id = $1 and status in ('applied','verifying') returning *`, [t.id, C.fees.tradieFreeMonths]);
    if (done) {
      status = "active";
      // The alert ops get names the two things nobody did for this tradie, because nobody was asked to:
      // the onboarding call, and the fee card they're on until that call happens.
      await event(db, null, "tradie_activated", "system", { tradie_id: t.id, business: t.business_name, by: "auto", checks: verifiedSet,
        onboarding_call: done.onboarding_call_at ? "done" : "not booked yet — they're on the default fee card until it happens" },
      { tradie_id: t.id, alert: true });
      await push.notify(t.user_id, { title: "You're live on InaSec",
        body: "Licence and ABN checked. Set up payouts, then book your 15-minute call so we can set your prices.", url: "/app/pro.html" });
    }
  } else if (!verified && ["applied", "verifying"].includes(t.status)) {
    await db.q("update tradies set verified = false, needs_review = true where id = $1", [t.id]);
  }

  await db.q("update tradies set paused_trades = $2, paused_reason = $3 where id = $1", [t.id, paused, reason]);
  // A paused tradie sitting online would be invisible to dispatch with no explanation on their own screen,
  // so take them offline for the trades they can still work only -- never off the platform.
  if (paused.length && (t.trades || []).every((x) => paused.includes(x)) && t.online) {
    await db.q("update tradies set online = false where id = $1", [t.id]);
    await push.notify(t.user_id, { title: "You've been taken offline", body: reason + ". Update it in the app and you're straight back on.", url: "/app/pro.html#profile" });
  }
  await syncLegacy(t.id, list);
  return { status, verified, verified_set: verifiedSet, paused_trades: paused, paused_reason: reason, summary: await summary({ ...t, status }, db) };
}

/*
  The Ops sheet, the apply form and older code all read the single licence, insurance and workers-comp columns
  on `tradies`. Those columns now follow the credential rows rather than the other way round, so there is one
  source of truth and the sheet keeps working unchanged.
*/
async function syncLegacy(tradieId, list) {
  const l = list || (await rows(tradieId));
  const lic = best(l, "licence"), ins = best(l, "public_liability"), wc = best(l, "workers_comp");
  const pol = best(l, "police_check"), war = best(l, "warranty");
  const months = war && war.detail ? parseInt(String(war.detail), 10) || null : null;
  await db.q(`update tradies set
      licence_number = coalesce($2, licence_number), licence_type = coalesce($3, licence_type), licence_expiry = coalesce($4, licence_expiry),
      insurer = coalesce($5, insurer), insurance_cover = coalesce($6, insurance_cover), insurance_expiry = coalesce($7, insurance_expiry),
      wc_policy = coalesce($8, wc_policy), wc_expiry = coalesce($9, wc_expiry),
      police_check_on = $10, warranty_months = $11
    where id = $1`,
    [tradieId, lic ? lic.number : null, lic ? lic.detail : null, lic ? lic.expiry : null,
      ins ? ins.issuer : null, ins ? ins.detail : null, ins ? ins.expiry : null,
      wc ? wc.number : null, wc ? wc.expiry : null, pol ? pol.issued_on : null, months]);
}

/*
  Expiry warnings. Runs from the ops tick, so it costs nothing extra.

  Each threshold in vetting.warnDays fires once per credential (warned_days remembers which), and the message
  says what stops if they do nothing -- "you'll stop getting plumbing jobs on 3 Dec", not "your document is
  expiring". A tradie who is offline when it lapses gets a text as well, because that is the one they'll read.
*/
async function warnExpiring() {
  const C = R.C();
  const thresholds = [].concat((C.vetting || {}).warnDays || [30, 14, 7]).map(Number).sort((a, b) => b - a);
  if (!thresholds.length) return 0;
  const due = await db.q(`select c.*, t.user_id, t.trades, t.first_name, t.status as tradie_status, u.phone
    from tradie_credentials c join tradies t on t.id = c.tradie_id join users u on u.id = t.user_id
    where c.status in ('declared','verified') and c.expiry is not null and t.status = 'active'
      and c.expiry <= (current_date + make_interval(days => $1))`, [thresholds[0]]);
  let sent = 0;
  for (const row of due) {
    const left = daysLeft(row.expiry);
    const hit = thresholds.find((d) => left <= d && !(row.warned_days || []).includes(d));
    if (hit === undefined) continue;
    const c = rule(row.kind) || { label: row.kind };
    const affected = (row.trades || []).filter((x) => coversTrade(c, x));
    const what = c.covers === "all" ? "jobs" : affected.length ? affected.join(" and ") + " jobs" : "some jobs";
    const when = new Date(ymd(row.expiry) + "T00:00:00Z").toLocaleDateString("en-AU", { day: "numeric", month: "long", timeZone: "UTC" });
    const line = left <= 0
      ? `Your ${c.label.toLowerCase()} has expired, so we've paused your ${what}. Update it in the app and you're straight back on.`
      : `Your ${c.label.toLowerCase()} expires on ${when}. After that we have to pause your ${what} until it's updated.`;
    // Every threshold this is already inside counts as warned. A certificate first seen five days out gets one
    // warning, not one a day as the 30, 14 and 7-day marks each come due in turn.
    await db.q("update tradie_credentials set warned_days = (select array(select distinct unnest(warned_days || $2::int[]))) where id = $1",
      [row.id, thresholds.filter((d) => left <= d)]);
    await push.notify(row.user_id, { title: left <= 0 ? c.label + " expired" : c.label + " expires in " + left + " days", body: line, url: "/app/pro.html#profile" });
    if (left <= Math.min(...thresholds)) {
      try { await require("./sms").send(row.phone, `InaSec: ${line}`); } catch (e) { console.error("expiry sms", e.message); }
    }
    await event(db, null, "credential_expiring", "system", { tradie_id: row.tradie_id, kind: row.kind, days_left: left, trades: affected }, { tradie_id: row.tradie_id, alert: left <= 0 });
    sent++;
  }
  return sent;
}

/*
  Called from the ops tick, which runs every minute. The work below is a once-a-day job -- register lookups are
  rate limited and an expiry warning is a thing you send in the morning, not at 2am -- so the clock lives in a
  row rather than in module memory, which a serverless function doesn't keep.
*/
async function maybeSweep(now = Date.now()) {
  const last = await db.one("select at from housekeeping where id = 'credentials'");
  if (last && now - new Date(last.at).getTime() < 20 * 3600000) return null;
  const hour = R.sydneyHour(now);
  if (!(hour >= 8 && hour < 19) && process.env.WR_FORCE_LIVE !== "1") return null;   // a text about paperwork can wait for daylight
  await db.q(`insert into housekeeping (id, note) values ('credentials', 'expiry warnings and register re-checks')
    on conflict (id) do update set at = now()`);
  const swept = await sweep();
  return Object.assign({ warned: await warnExpiring() }, swept);
}

// Daily: re-check registers for anyone still waiting, and recompute pauses for everyone with a dated credential.
async function sweep() {
  // Anyone still on the old columns gets their rows built (assess does it), so nobody sits with an unknown
  // licence until the day they happen to open the app.
  const legacy = await db.q(`select id from tradies t where t.status in ('active','suspended')
    and not exists (select 1 from tradie_credentials c where c.tradie_id = t.id) limit 200`);
  for (const r of legacy) await assess(r.id).catch((e) => console.error("backfill", r.id, e.message));
  const waiting = await db.q("select * from tradies where status in ('applied','verifying') and created_at > now() - interval '60 days'");
  for (const t of waiting) { await verifyAll(t).catch((e) => console.error("sweep verify", t.id, e.message)); await assess(t.id).catch((e) => console.error("sweep assess", t.id, e.message)); }
  const dated = await db.q(`select distinct tradie_id from tradie_credentials where expiry is not null and status in ('declared','verified','expired')
    and expiry <= (current_date + interval '45 days')`);
  for (const r of dated) await assess(r.tradie_id).catch((e) => console.error("sweep assess", r.tradie_id, e.message));
  return { checked: waiting.length, reassessed: dated.length };
}

module.exports = { kinds, rule, coversTrade, gatingKinds, applies, current, daysLeft, ymd, rows, best, summary, save, remove, docOnFile,
  verifyRow, verifyAll, fromApplication, assess, syncLegacy, warnExpiring, sweep, maybeSweep, parseDate };
