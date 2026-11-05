/*
  Customer <-> tradie contact without either side ever seeing the other's number.

  Messages
    Sent in the app (chat window on both sides). Each one is stored, pushed to the other person's phone and
    texted to them from our relay number (SMS_RELAY_NUMBER). Replying to that text works too: the provider
    posts the reply to POST /api/v1/sms/inbound?key=RELAY_WEBHOOK_KEY, we match the sender's number to their
    job in progress and pass it on the same way. Until a relay number is rented, texts go out from the normal
    sender ID with a link back to the chat instead (replies by text can't come back without a real number).

  Calls
    Tapping Call asks the voice provider (Twilio) to ring the caller's own phone from our number and, when they
    answer, connect them to the other person, also from our number. Calling the relay number back works the
    same way. Off until VOICE_USER / VOICE_KEY / VOICE_NUMBER are set; the apps then offer a message instead.

  Every message and call attempt is kept against the job (messages, calls), shows in the Ops sheet, and is
  the record we rely on for "can't get in" (api/_lib/tradie.js noAccess).
*/
const db = require("./db");
const R = require("./rules");
const push = require("./push");
const sms = require("./sms");
const { fail, text, timingSafeEqual } = require("./http");
const { event } = require("./events");

// Contact is open from booking until a few hours after the job is marked complete.
const OPEN = ["booked", "on_way", "close_by", "arrived", "completed"];
const AFTER_COMPLETE_HOURS = 6;

function contactOpen(job) {
  if (!job || !OPEN.includes(job.status)) return false;
  if (job.status === "completed" && job.completed_at && Date.now() - new Date(job.completed_at).getTime() > AFTER_COMPLETE_HOURS * 3600000) return false;
  return true;
}

async function partiesOf(job) {
  const t = job.tradie_id ? await db.one(`select t.id, t.first_name, t.user_id, u.phone from tradies t join users u on u.id = t.user_id where t.id = $1`, [job.tradie_id]) : null;
  return {
    customer: { side: "customer", name: job.customer_name || "Your customer", phone: job.customer_phone, user_id: job.customer_id },
    tradie: t ? { side: "tradie", name: t.first_name, phone: t.phone, user_id: t.user_id, tradie_id: t.id } : null,
  };
}

const tradeWord = (job) => ((R.C().trades.find((x) => x.id === job.trade) || {}).label || "tradie").toLowerCase();

function view(m) { return { id: Number(m.id), from: m.sender, body: m.body, via: m.via, at: new Date(m.created_at).getTime() }; }

async function list(job) {
  const rows = await db.q("select * from messages where job_id = $1 order by id limit 300", [job.id]);
  return { messages: rows.map(view), open: contactOpen(job), calls: voiceConfigured(), texts_reply: !!sms.relayNumber() };
}

// Store a message and get it to the other person: push, plus a text from the relay number.
async function deliver(job, fromSide, body, via) {
  const max = (R.C().contact || {}).maxMessage || 600;
  const clean = text(body, max);
  if (!clean) fail(400, "empty", "Type a message first.");
  if (!contactOpen(job)) fail(409, "closed", "Messages for this job have closed. Contact us if you need help.");
  const p = await partiesOf(job);
  const from = p[fromSide], to = fromSide === "customer" ? p.tradie : p.customer;
  if (!to) fail(409, "no_tradie", "No tradie is booked yet.");
  const m = await db.one("insert into messages (job_id, sender, body, via) values ($1, $2, $3, $4) returning *", [job.id, fromSide, clean, via]);

  await push.notify(to.user_id, {
    title: fromSide === "customer" ? `Message from ${from.name}` : `${from.name} (your ${tradeWord(job)})`,
    body: clean.slice(0, 140), url: to.side === "tradie" ? "/app/pro.html#chat" : "/app/#chat", tag: "chat-" + job.id,
  });

  if (to.phone && sms.configured()) {
    const relay = sms.relayNumber();
    const who = fromSide === "customer" ? `${from.name} (WizzRepairs customer, ${job.id})` : `${from.name}, your WizzRepairs ${tradeWord(job)}`;
    const link = "https://" + R.C().domain + (to.side === "tradie" ? "/app/pro.html#chat" : "/app/#chat");
    const tail = relay ? "Reply to this text to answer." : `Reply in the app: ${link}`;
    try {
      await sms.raw(to.phone, `${who}: ${clean}\n\n${tail}`, relay || undefined);
      await db.q("update messages set texted = true where id = $1", [m.id]);
    } catch (e) { console.error("relay sms", job.id, e.message); }
  }
  return view(m);
}

// ---------------------------------------------------------------- texts coming back in
function inboundAllowed(req) {
  const key = process.env.RELAY_WEBHOOK_KEY || "";
  const got = new URL(req.url, "http://x").searchParams.get("key") || "";
  if (key.length < 24 || !timingSafeEqual(got, key)) fail(401, "not_allowed");
}

function e164(v) {
  const d = String(v || "").replace(/[^\d+]/g, "");
  if (/^\+614\d{8}$/.test(d)) return d;
  if (/^04\d{8}$/.test(d)) return "+61" + d.slice(1);
  if (/^614\d{8}$/.test(d)) return "+" + d;
  return null;
}

// The job in progress for whoever this phone belongs to. Each side has at most one live job at a time.
async function jobForPhone(phone) {
  return db.one(`select j.*, case when j.customer_phone = $1 then 'customer' else 'tradie' end as side
    from jobs j left join tradies t on t.id = j.tradie_id left join users u on u.id = t.user_id
    where (j.customer_phone = $1 or u.phone = $1) and j.status = any($2::text[])
    order by j.booked_at desc nulls last limit 1`, [phone, OPEN]);
}

// ClickSend (JSON or form: from, body|message) and Twilio (form: From, Body) both land here.
async function inbound(req, b) {
  inboundAllowed(req);
  const phone = e164(b.From || b.from || b.originalsenderid || b.sender);
  const body = String(b.Body || b.body || b.message || "").trim();
  if (!phone || !body) return { ok: true, ignored: "empty" };

  if (/^\s*(stop|unsubscribe)\s*$/i.test(body)) {
    const t = await db.one("update tradies t set weather_sms = false from users u where u.id = t.user_id and u.phone = $1 returning t.id", [phone]);
    if (t) { await event(db, null, "weather_sms_off", "tradie", null, { tradie_id: t.id }); return { ok: true, stopped: true }; }
  }

  // A digit, or ON/OFF/SNOOZE, is a tradie working their shift by text rather than a message for a customer.
  const cmd = await tradieCommand(phone, body);
  if (cmd) return cmd;

  const job = await jobForPhone(phone);
  if (!job || !contactOpen(job)) {
    // Once a day at most, so a closed loop of auto-replies can't run up a bill.
    const recent = await db.one("select 1 from job_events where kind = 'relay_unmatched' and detail->>'phone' = $1 and created_at > now() - interval '1 day'", [phone]);
    await event(db, null, "relay_unmatched", "system", { phone, body: body.slice(0, 200) }, { alert: !recent });
    if (!recent && sms.relayNumber()) {
      try { await sms.raw(phone, "WizzRepairs: this number only passes on messages for a job in progress. For help, email hello@" + R.C().domain + ".", sms.relayNumber()); } catch (_) {}
    }
    return { ok: true, matched: false };
  }
  await deliver(job, job.side, body, "sms");
  return { ok: true, matched: true, job_id: job.id };
}

// ---------------------------------------------------------------- answering an offer without the app
/*
  A tradie working their shift by text.

  Accepting has to work with the app closed, because the whole dispatch design rests on the phone never
  being the thing that has to stay awake. A digit takes the job at that band -- the band is the accept,
  since it carries both the commitment and the price -- and ON, OFF and SNOOZE run the shift itself, for
  the tradie in a roof cavity with no data who still has a bar of signal.

  Returns null when the text isn't one of these, so an ordinary message still reaches the customer.
*/
const BAND_KEYS = ["fast", "hour", "hrs3", "later"];

async function tradieCommand(phone, body) {
  const word = String(body).trim().toLowerCase().replace(/[.!]+$/, "");
  const digit = /^[1-9]$/.test(word) ? Number(word) : null;
  if (!digit && !["on", "off", "snooze"].includes(word)) return null;

  const t = await db.one("select t.*, u.id as uid from tradies t join users u on u.id = t.user_id where u.phone = $1", [phone]);
  if (!t) return null;
  const tradie = require("./tradie");
  const reply = async (text) => { try { await sms.send(phone, "WizzRepairs: " + text); } catch (e) { console.error("cmd reply", e.message); } };

  if (word === "on" || word === "off") {
    try {
      await tradie.setOnline({ id: t.uid }, word === "on");
      const now = await db.one("select online, online_until from tradies where id = $1", [t.id]);
      await reply(word === "on"
        ? `you're online until ${localTime(now.online_until, t.timezone)}. Jobs will come through to this number.`
        : "you're offline. No more job texts until you go back on.");
    } catch (e) {
      await reply(e.body && e.body.message ? e.body.message : "we couldn't change that. Open the app and try there.");
    }
    return { ok: true, command: word };
  }

  if (word === "snooze") {
    await tradie.snooze({ id: t.uid }, R.C().rules.snoozeMin);
    await reply(`quiet for ${R.C().rules.snoozeMin} minutes. You're still on shift. Reply ON to come back sooner.`);
    return { ok: true, command: "snooze" };
  }

  // A digit answers the offer they were sent most recently and that is still open.
  const d = await db.one(`select d.*, j.issue, j.address, j.postcode from dispatches d join jobs j on j.id = d.job_id
    where d.tradie_id = $1 and d.response is null and d.expires_at > now() and j.status = 'offers'
    order by d.notified_at desc limit 1`, [t.id]);
  if (!d) { await reply("there's no job waiting on your answer right now."); return { ok: true, command: "stale" }; }

  if (digit === 9) {
    await tradie.pass({ id: t.uid }, d.job_id);
    await reply("passed. We've offered it to someone else.");
    return { ok: true, command: "pass", job_id: d.job_id };
  }
  const tier = BAND_KEYS[digit - 1];
  if (!tier) { await reply(`reply 1 to ${BAND_KEYS.length} for how soon you can be there, or 9 to pass.`); return { ok: true, command: "unknown" }; }
  try {
    const out = await tradie.sendOffer({ id: t.uid }, d.job_id, { tier });
    const o = out.offer || {};
    await reply(`offer sent: ${o.band || tier}, you get $${o.you_get != null ? o.you_get : "-"}. We'll text you if the customer picks you.`);
    return { ok: true, command: "offer", job_id: d.job_id, tier };
  } catch (e) {
    await reply(e.body && e.body.message ? e.body.message : "that didn't go through. Open the app and try there.");
    return { ok: true, command: "offer_failed", job_id: d.job_id };
  }
}

function localTime(at, tz) {
  if (!at) return "later today";
  try {
    return new Intl.DateTimeFormat("en-AU", { timeZone: tz || "Australia/Sydney", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(at)).replace(/\s/g, "").toLowerCase();
  } catch { return "later today"; }
}

/*
  Ring a tradie about an emergency nobody has answered.

  A call is the only thing available to a web app that behaves like a native alert: saved as a contact
  with Emergency Bypass on, it rings through Do Not Disturb at two in the morning, which no web push
  can do. It only ever goes to a tradie who asked to be rung.
*/
async function ringOffer(tradie, job) {
  if (!voiceConfigured() && !dialer) return false;
  const url = `${appUrl()}/api/v1/voice/offer?job=${encodeURIComponent(job.id)}&tradie=${encodeURIComponent(tradie.id)}&key=${hookKey()}`;
  return (dialer ? await dialer(tradie.phone, url) : await twilioCall(tradie.phone, url)) || true;
}

const gather = (action, say, fallback) => twiml(
  `<Gather numDigits="1" timeout="10" action="${xmlEsc(action)}" method="POST"><Say voice="alice" language="en-AU">${xmlEsc(say)}</Say></Gather>` +
  `<Say voice="alice" language="en-AU">${xmlEsc(fallback)}</Say><Hangup/>`);

// They answered: read out the job and the bands, and take one key. Four bands and a pass fit a keypad
// exactly, which is the thing that makes a phone call a real accept and not a cut-down one.
async function voiceOffer(req, b) {
  inboundAllowed(req);
  const p = new URL(req.url, "http://x").searchParams;
  const jobId = p.get("job") || "", tradieId = p.get("tradie") || "";
  const J = require("./jobs"), F = require("./fees");
  const job = await db.one("select * from jobs where id = $1", [jobId]);
  if (!job || job.status !== "offers") return sorry("That job has already gone. Thanks anyway.");
  const prices = F.priceList(await F.cardFor(tradieId, job.trade));
  const bands = prices.map((x, i) => `Press ${i + 1} for ${x.band}, at ${Math.round(x.price)} dollars`).join(". ");
  const say = `WizzRepairs. ${job.issue}, in ${J.suburb(job.address, job.postcode)}. ${bands}. Press 9 to pass.`;
  const action = `${appUrl()}/api/v1/voice/offer-key?job=${encodeURIComponent(jobId)}&tradie=${encodeURIComponent(tradieId)}&key=${hookKey()}`;
  return gather(action, say, "We didn't catch that, so we've left the job in your app.");
}

async function voiceOfferKey(req, b) {
  inboundAllowed(req);
  const p = new URL(req.url, "http://x").searchParams;
  const jobId = p.get("job") || "", tradieId = p.get("tradie") || "";
  const digit = String((b && (b.Digits || b.digits)) || "").trim();
  const t = await db.one("select t.id, u.id as uid from tradies t join users u on u.id = t.user_id where t.id = $1", [tradieId]);
  if (!t) return sorry("We couldn't match your account. Sorry about that.");
  const tradie = require("./tradie");
  if (digit === "9") {
    try { await tradie.pass({ id: t.uid }, jobId); } catch (_) {}
    return sorry("No problem. We'll offer it to someone else.");
  }
  const tier = BAND_KEYS[Number(digit) - 1];
  if (!tier) return sorry("We didn't catch that, so we've left the job in your app.");
  try {
    const out = await tradie.sendOffer({ id: t.uid }, jobId, { tier });
    const o = out.offer || {};
    return sorry(`Thanks. Your offer is in for ${o.band || tier}. We'll text you if the customer picks you.`);
  } catch (e) {
    return sorry("That didn't go through. The job is still in your app.");
  }
}

// ---------------------------------------------------------------- calls
function voiceConfigured() { return !!(process.env.VOICE_USER && process.env.VOICE_KEY && process.env.VOICE_NUMBER); }
let dialer = null;   // tests swap this out
function setDialer(fn) { dialer = fn; }

function appUrl() { return String(process.env.APP_URL || "https://" + R.C().domain).replace(/\/$/, ""); }
function hookKey() { return encodeURIComponent(process.env.RELAY_WEBHOOK_KEY || ""); }

async function call(job, fromSide) {
  if (!contactOpen(job)) fail(409, "closed", "Calls for this job have closed. Contact us if you need help.");
  if (!voiceConfigured()) fail(503, "calls_off", "Calling through the app isn't switched on yet. Send a message instead and they'll get it as a text.");
  const p = await partiesOf(job);
  const me = p[fromSide], them = fromSide === "customer" ? p.tradie : p.customer;
  if (!me || !them || !me.phone || !them.phone) fail(409, "no_number", "We can't connect this call. Send a message instead.");
  const row = await db.one("insert into calls (job_id, caller) values ($1, $2) returning *", [job.id, fromSide]);
  const bridge = `${appUrl()}/api/v1/voice/bridge?call=${row.id}&key=${hookKey()}`;
  try {
    const sid = dialer ? await dialer(me.phone, bridge) : await twilioCall(me.phone, bridge);
    await db.q("update calls set provider_id = $2, status = 'ringing' where id = $1", [row.id, sid || null]);
  } catch (e) {
    await db.q("update calls set status = 'failed' where id = $1", [row.id]);
    console.error("call", job.id, e.message);
    fail(502, "call_failed", "The call didn't connect. Try again, or send a message.");
  }
  return { ok: true, calling: true, message: `We're ringing your phone now. Answer it and we'll connect you to ${them.side === "tradie" ? them.name : "the customer"}. Your number stays private.` };
}

async function twilioCall(to, url) {
  const sid = process.env.VOICE_USER;
  const form = new URLSearchParams({ To: to, From: process.env.VOICE_NUMBER, Url: url, Method: "POST", Timeout: "25" });
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Calls.json`, {
    method: "POST", body: form.toString(),
    headers: { Authorization: "Basic " + Buffer.from(sid + ":" + process.env.VOICE_KEY).toString("base64"), "Content-Type": "application/x-www-form-urlencoded" },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("voice " + r.status + " " + (j.message || ""));
  return j.sid;
}

const xmlEsc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[c]));
const twiml = (inner) => ({ __xml: `<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>` });
const dial = (to, say) => twiml(`<Say voice="alice" language="en-AU">${xmlEsc(say)}</Say><Dial callerId="${xmlEsc(process.env.VOICE_NUMBER || "")}" timeLimit="1800" timeout="25"><Number>${xmlEsc(to)}</Number></Dial>`);
const sorry = (say) => twiml(`<Say voice="alice" language="en-AU">${xmlEsc(say)}</Say><Hangup/>`);

// The caller answered our call: connect them to the other side.
async function bridge(req) {
  inboundAllowed(req);
  const id = new URL(req.url, "http://x").searchParams.get("call") || "";
  const c = /^[0-9a-f-]{36}$/i.test(id) ? await db.one("select * from calls where id = $1", [id]) : null;
  const job = c ? await db.one("select * from jobs where id = $1", [c.job_id]) : null;
  if (!c || !contactOpen(job)) return sorry("Sorry, this job has closed. Please message us through the app.");
  const p = await partiesOf(job), them = c.caller === "customer" ? p.tradie : p.customer;
  await db.q("update calls set status = 'connecting' where id = $1", [c.id]);
  await event(db, job.id, "call", c.caller, { call_id: c.id }, { tradie_id: job.tradie_id });
  return dial(them.phone, c.caller === "customer" ? `Connecting you to ${p.tradie.name} from WizzRepairs.` : "Connecting you to your WizzRepairs customer.");
}

// Someone rang the relay number directly (e.g. called back a missed call).
async function voiceInbound(req, b) {
  inboundAllowed(req);
  const phone = e164(b.From || b.from);
  const job = phone ? await jobForPhone(phone) : null;
  if (!job || !contactOpen(job)) return sorry("This is WizzRepairs. This number only connects calls for a job in progress. Please email us for help.");
  const p = await partiesOf(job), them = job.side === "customer" ? p.tradie : p.customer;
  const row = await db.one("insert into calls (job_id, caller, status) values ($1, $2, 'connecting') returning id", [job.id, job.side]);
  await event(db, job.id, "call", job.side, { call_id: row.id, inbound: true }, { tradie_id: job.tradie_id });
  return dial(them.phone, "Connecting you now.");
}

// How many times the tradie has tried to reach the customer since they arrived (messages and calls).
async function attemptsSince(jobId, since) {
  const r = await db.one(`select
      (select count(*) from messages where job_id = $1 and sender = 'tradie' and created_at >= $2)::int +
      (select count(*) from calls where job_id = $1 and caller = 'tradie' and created_at >= $2)::int as n`, [jobId, since]);
  return r.n;
}

module.exports = { list, deliver, inbound, call, bridge, voiceInbound, contactOpen, attemptsSince, voiceConfigured, setDialer, e164,
  tradieCommand, ringOffer, voiceOffer, voiceOfferKey, BAND_KEYS };
