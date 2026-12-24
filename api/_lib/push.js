/*
  Web push to the customer and tradie apps (works on Android, desktop, and iPhone when the app is added to the home screen).
  Env: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (mailto:ops@inasec.com.au).
  Generate keys once with: npx web-push generate-vapid-keys
  Missing keys = web push is skipped (the apps still poll while open).

  The native InaSec Pro app (mobile/) registers an Expo push token instead (POST /push/device). Those go through Expo's
  push service, which passes them to Apple and Google. No key needed; set EXPO_ACCESS_TOKEN only if "enhanced security
  for push" is turned on in the Expo account. Only tradie messages (url /app/pro.html...) go to the tradie app.
*/
const db = require("./db");
const { fail } = require("./http");
let ready = null, sender = null;

function lib() {
  if (sender) return sender;
  if (ready !== null) return ready;
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return (ready = false);
  const wp = require("web-push");
  wp.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:ops@inasec.com.au", process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  return (ready = wp);
}
function setSender(s) { sender = s; }

const EXPO_URL = "https://exp.host/--/api/v2/push/send";
const EXPO_TOKEN = /^Expo(nent)?PushToken\[[^\]\s]{10,200}\]$/;
async function postToExpo(messages) {
  const headers = { "Content-Type": "application/json", Accept: "application/json" };
  if (process.env.EXPO_ACCESS_TOKEN) headers.Authorization = "Bearer " + process.env.EXPO_ACCESS_TOKEN;
  const r = await fetch(EXPO_URL, { method: "POST", headers, body: JSON.stringify(messages), signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error("expo push " + r.status);
  return (await r.json()).data || [];
}
let expoSender = postToExpo;
function setExpoSender(fn) { expoSender = fn || postToExpo; }

// The app creates these two Android channels (mobile/src/lib/push.ts). A new job is the one alert that can't wait.
function nativeMessage(token, msg) {
  const newJob = /#offers$/.test(msg.url || "");
  return { to: token, title: msg.title, body: msg.body, sound: "default", priority: "high", ttl: newJob ? 120 : 3600,
    channelId: newJob ? "jobs" : "updates", interruptionLevel: newJob ? "time-sensitive" : "active",
    data: { url: msg.url || null, tag: msg.tag || null } };
}

async function notifyDevices(ids, msg) {
  if (!/^\/app\/pro\.html/.test(msg.url || "")) return 0;
  const devices = await db.q("select token from push_devices where user_id = any($1::uuid[]) and last_seen_at > now() - interval '90 days'", [ids]);
  let sent = 0;
  for (let i = 0; i < devices.length; i += 100) {
    const batch = devices.slice(i, i + 100);
    try {
      const tickets = await expoSender(batch.map((d) => nativeMessage(d.token, msg)));
      for (let k = 0; k < batch.length; k++) {
        const t = tickets[k] || {};
        if (t.status === "ok") sent++;
        else if (t.details && t.details.error === "DeviceNotRegistered") await db.q("delete from push_devices where token = $1", [batch[k].token]);
        else console.error("native push failed", t.message || "no ticket");
      }
    } catch (e) { console.error("native push failed", e.message); }   // never let an alert break the job itself
  }
  return sent;
}

async function addDevice(user, b) {
  const token = String(b.token || "");
  if (!EXPO_TOKEN.test(token)) fail(400, "bad_token", "That isn't a push token.");
  if (!["ios", "android"].includes(b.platform)) fail(400, "bad_platform", "platform must be ios or android.");
  // A phone belongs to whoever signed in on it last.
  await db.q(`insert into push_devices (token, user_id, platform) values ($1, $2, $3)
    on conflict (token) do update set user_id = excluded.user_id, platform = excluded.platform, last_seen_at = now()`, [token, user.id, b.platform]);
  return { ok: true };
}
async function removeDevice(user, b) {
  await db.q("delete from push_devices where token = $1 and user_id = $2", [String(b.token || ""), user.id]);
  return { ok: true };
}

async function notify(userIds, msg) {
  const ids = [].concat(userIds).filter(Boolean);
  if (!ids.length) return 0;
  const [web, native] = await Promise.all([notifyWeb(ids, msg), notifyDevices(ids, msg)]);
  return web + native;
}

async function notifyWeb(ids, msg) {
  const wp = lib();
  if (!wp) return 0;
  const subs = await db.q("select * from push_subscriptions where user_id = any($1::uuid[])", [ids]);
  let sent = 0;
  await Promise.all(subs.map(async (s) => {
    try {
      await wp.sendNotification({ endpoint: s.endpoint, keys: s.keys }, JSON.stringify(msg), { TTL: 600, urgency: "high" });
      sent++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) await db.q("delete from push_subscriptions where endpoint = $1", [s.endpoint]);
      else console.error("push failed", e.statusCode || e.message);
    }
  }));
  return sent;
}

async function notifyTradies(tradieIds, msg) {
  const ids = [].concat(tradieIds).filter(Boolean);
  if (!ids.length) return 0;
  const rows = await db.q("select user_id from tradies where id = any($1::text[])", [ids]);
  return notify(rows.map((r) => r.user_id), msg);
}

module.exports = { notify, notifyTradies, setSender, setExpoSender, addDevice, removeDevice };
