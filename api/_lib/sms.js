/*
  Sending a text message.

  One small adapter per provider, chosen by SMS_PROVIDER. Switching provider is an env var
  change, not a code change. Tests swap the whole sender out with setSender().

  ClickSend (default)   SMS_PROVIDER=clicksend  SMS_USER=<api username>  SMS_KEY=<api key>
  Twilio                SMS_PROVIDER=twilio     SMS_USER=<account SID>   SMS_KEY=<auth token>  SMS_FROM=<your Twilio number>
  Cellcast              SMS_PROVIDER=cellcast   SMS_KEY=<app key>

  SMS_FROM is the sender ID shown on the message. Australian alphanumeric sender IDs are
  limited to 11 characters and can't receive replies, which is fine for a one-way code.

  SMS_RELAY_NUMBER is a real mobile number we rent (ClickSend dedicated number or a Twilio number) that CAN
  receive replies. Messages between a customer and their tradie are sent from it, so a reply comes back to us
  (POST /api/v1/sms/inbound) and we pass it on. Neither side ever sees the other's number. See api/_lib/relay.js.
*/
const { fail } = require("./http");

let sender = null; // tests swap this out

function setSender(fn) { sender = fn; }

function need(name) {
  const v = process.env[name];
  if (!v) throw new Error(name + " is not set");
  return v;
}

function basic(user, key) {
  return "Basic " + Buffer.from(user + ":" + key).toString("base64");
}

// Throws on anything that isn't a clean send, so the caller can decide what the user sees.
async function post(url, opts) {
  const r = await fetch(url, opts);
  const body = await r.text();
  if (!r.ok) throw new Error("sms " + r.status + " " + body.slice(0, 300));
  return body;
}

const providers = {
  async clicksend(to, text, fromOverride) {
    const from = fromOverride || process.env.SMS_FROM || "";
    const msg = { source: "wizzrepairs", body: text, to };
    if (from) msg.from = from;
    const body = await post("https://rest.clicksend.com/v3/sms/send", {
      method: "POST",
      headers: { Authorization: basic(need("SMS_USER"), need("SMS_KEY")), "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [msg] }),
    });
    // ClickSend answers 200 even when a message is rejected, so check the per-message status.
    let j = null;
    try { j = JSON.parse(body); } catch (_) {}
    const m = j && j.data && j.data.messages && j.data.messages[0];
    if (m && m.status && !/^SUCCESS$/i.test(m.status)) throw new Error("sms rejected: " + m.status);
    if (j && j.response_code && !/^SUCCESS$/i.test(j.response_code)) throw new Error("sms rejected: " + j.response_code);
  },

  async twilio(to, text, fromOverride) {
    const sid = need("SMS_USER");
    const form = new URLSearchParams({ To: to, From: fromOverride || need("SMS_FROM"), Body: text });
    await post(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
      method: "POST",
      headers: { Authorization: basic(sid, need("SMS_KEY")), "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
  },

  async cellcast(to, text, fromOverride) {
    const body = await post("https://cellcast.com.au/api/v3/send-sms", {
      method: "POST",
      headers: { APPKEY: need("SMS_KEY"), "Content-Type": "application/json" },
      body: JSON.stringify({ sms_text: text, numbers: [to], from: fromOverride || process.env.SMS_FROM || undefined }),
    });
    let j = null;
    try { j = JSON.parse(body); } catch (_) {}
    if (j && j.meta && j.meta.status && !/^SUCCESS$/i.test(j.meta.status)) throw new Error("sms rejected: " + j.meta.status);
  },
};

function configured() {
  if (sender) return true;
  const name = (process.env.SMS_PROVIDER || "clicksend").toLowerCase();
  if (name === "twilio") return !!(process.env.SMS_USER && process.env.SMS_KEY && process.env.SMS_FROM);
  if (name === "cellcast") return !!process.env.SMS_KEY;
  return !!(process.env.SMS_USER && process.env.SMS_KEY);
}

async function send(to, text) {
  if (sender) return sender(to, text);
  const name = (process.env.SMS_PROVIDER || "clicksend").toLowerCase();
  const fn = providers[name];
  if (!fn) throw new Error("Unknown SMS_PROVIDER: " + name);
  try {
    await fn(to, text);
  } catch (e) {
    console.error("sms send failed", e.message);
    fail(502, "sms_failed", "We couldn't send the code. Try again in a moment.");
  }
}

// Any other text (relay, alerts). Throws a plain error; the caller decides what anyone sees. `from` defaults to SMS_FROM.
async function raw(to, text, from) {
  if (sender) return sender(to, text, from);
  const name = (process.env.SMS_PROVIDER || "clicksend").toLowerCase();
  const fn = providers[name];
  if (!fn) throw new Error("Unknown SMS_PROVIDER: " + name);
  return fn(to, text, from);
}

// The number customer <-> tradie texts are sent from. Null until one is rented and set.
function relayNumber() { return process.env.SMS_RELAY_NUMBER || null; }

module.exports = { send, raw, setSender, configured, relayNumber };
