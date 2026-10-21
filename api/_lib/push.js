/*
  Web push to the customer and tradie apps (works on Android, desktop, and iPhone when the app is added to the home screen).
  Env: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (mailto:ops@wizzrepairs.com).
  Generate keys once with: npx web-push generate-vapid-keys
  Missing keys = push is skipped (the apps still poll while open).
*/
const db = require("./db");
let ready = null, sender = null;

function lib() {
  if (sender) return sender;
  if (ready !== null) return ready;
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return (ready = false);
  const wp = require("web-push");
  wp.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:ops@wizzrepairs.com", process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  return (ready = wp);
}
function setSender(s) { sender = s; }

async function notify(userIds, msg) {
  const wp = lib();
  if (!wp) return 0;
  const ids = [].concat(userIds).filter(Boolean);
  if (!ids.length) return 0;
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

module.exports = { notify, notifyTradies, setSender };
