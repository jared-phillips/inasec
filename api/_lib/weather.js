/*
  Severe weather alerts for tradies.

  Storms, flash flooding and heavy rain are when emergency call-outs spike, so when the Bureau of Meteorology
  issues a warning that covers our zone we tell every approved tradie, so they can go online.

  Source: the Bureau's public NSW warnings feed (free, no key; config.js weatherAlerts.feedUrl). We only read
  warning titles, which name the hazard and the area, e.g. "Severe Thunderstorm Warning for Sydney Metropolitan".
  Each warning is sent once (weather_alerts table). The check runs from ops.tick(), which the Ops sheet calls every
  minute, and looks at the feed at most every weatherAlerts.everyMin minutes.

  Tradies get a push notification, and a text if config weatherAlerts.sms is on. Replying STOP to that text
  turns weather texts off for that tradie (handled in api/_lib/relay.js).
*/
const db = require("./db");
const R = require("./rules");
const push = require("./push");
const sms = require("./sms");
const { event } = require("./events");

let fetcher = (url) => fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (WizzRepairs severe weather check; ops@wizzrepairs.com)" } }).then((r) => {
  if (!r.ok) throw new Error("feed " + r.status);
  return r.text();
});
function setFetcher(fn) { fetcher = fn; }

function cfg() { return R.C().weatherAlerts || {}; }

const decode = (s) => String(s || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').trim();

// Warnings in the feed that matter to us: the right hazard, in our area.
function relevant(xml) {
  const c = cfg();
  const hazards = (c.hazards || []).map((h) => h.toLowerCase());
  const areas = (c.areas || []).map((a) => a.toLowerCase());
  const items = String(xml).match(/<item[\s\S]*?<\/item>/g) || [];
  const out = [];
  for (const it of items) {
    const title = decode((it.match(/<title>([\s\S]*?)<\/title>/) || [])[1]);
    if (!title) continue;
    const t = title.toLowerCase();
    if (/cancel/.test(t)) continue;                              // "...cancellation" is good news, not a reason to go online
    if (!hazards.some((h) => t.includes(h))) continue;
    if (!areas.some((a) => t.includes(a))) continue;
    const link = decode((it.match(/<link>([\s\S]*?)<\/link>/) || [])[1]);
    const guid = decode((it.match(/<guid[^>]*>([\s\S]*?)<\/guid>/) || [])[1]);
    const pub = decode((it.match(/<pubDate>([\s\S]*?)<\/pubDate>/) || [])[1]);
    out.push({ id: (guid || link || title).slice(0, 200), title, link, issued_at: pub ? new Date(pub) : null });
  }
  return out;
}

function plain(title) {
  // "Severe Thunderstorm Warning for Sydney Metropolitan" -> "severe thunderstorm warning for Sydney Metropolitan"
  return title.replace(/^(\w)/, (m) => m.toLowerCase());
}

async function notify(w) {
  const c = cfg();
  const tradies = await db.q(`select t.id, t.first_name, t.online, t.weather_sms, u.phone from tradies t join users u on u.id = t.user_id
    where t.status = 'active'`);
  if (!tradies.length) return 0;
  const offline = tradies.filter((t) => !t.online);
  await push.notifyTradies(tradies.map((t) => t.id), {
    title: "Storm warning: expect emergency jobs",
    body: `The Bureau has issued a ${plain(w.title)}. Go online to catch the call-outs.`,
    url: "/app/pro.html", tag: "weather-" + w.id.slice(-40),
  });
  if (c.sms && sms.configured()) {
    const site = "https://" + R.C().domain + "/app/pro.html";
    for (const t of offline.filter((x) => x.weather_sms !== false && x.phone)) {
      try {
        await sms.raw(t.phone, `WizzRepairs: the Bureau has issued a ${plain(w.title)}. Expect emergency call-outs. Go online: ${site} Reply STOP to stop weather texts.`);
      } catch (e) { console.error("weather sms", t.id, e.message); }
    }
  }
  return tradies.length;
}

// Called every minute; does real work at most every everyMin minutes. Returns what it did, for the tick log.
async function maybeCheck(now = Date.now()) {
  const c = cfg();
  if (!c.feedUrl) return null;
  const last = await db.one("select created_at from weather_alerts where id = '_last_check'");
  if (last && now - new Date(last.created_at).getTime() < (c.everyMin || 15) * 60000) return null;
  await db.q(`insert into weather_alerts (id, title, created_at) values ('_last_check', 'last time the feed was read', now())
    on conflict (id) do update set created_at = now()`);
  return check();
}

async function check() {
  const xml = await fetcher(cfg().feedUrl);
  const found = relevant(xml);
  let sent = 0;
  for (const w of found) {
    const fresh = await db.one(`insert into weather_alerts (id, title, area, issued_at) values ($1, $2, $3, $4)
      on conflict (id) do nothing returning id`, [w.id, w.title, w.link || null, w.issued_at]);
    if (!fresh) continue;
    const n = await notify(w);
    await db.q("update weather_alerts set sent_to = $2 where id = $1", [w.id, n]);
    await event(db, null, "weather_alert", "system", { title: w.title, tradies: n }, { alert: true });
    sent++;
  }
  return { warnings: found.length, new: sent };
}

module.exports = { maybeCheck, check, relevant, setFetcher };
