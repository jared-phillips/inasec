/*
  Distances, the job's coordinates, and the GPS-derived ETA.

  Two deliberate limits, because getting these wrong costs real money:

  1. Nothing here ever changes `arrive_by`. That timestamp is the tradie's own committed ETA and the late rule
     (rules.lateGraceMin) forfeits their call-out against it. A GPS reading is an estimate, often a poor one in
     a tunnel or a basement carpark, so it only ever drives what's on screen.
  2. Nothing here advances a job to `arrived`. Arriving captures the customer's card. A geofence can say
     "you look like you're here" and offer the button; a person still has to press it.

  Geocoding is a swappable adapter, same shape as sms.js, because the public Nominatim service is fine at a few
  jobs a day and wrong for a real business. Each job is geocoded at most once and the answer is kept on the job
  row, so a day's work is a handful of lookups. Set GEOCODER=none to switch it off entirely: the maps then show
  the tradie moving without a destination pin and nothing else changes.
*/
const db = require("./db");
const R = require("./rules");

const EARTH_M = 6371008.8;
const rad = (d) => (d * Math.PI) / 180;

// Straight-line metres between two points.
function metresBetween(a, b) {
  if (!ok(a) || !ok(b)) return null;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * EARTH_M * Math.asin(Math.sqrt(h)));
}

function ok(p) {
  return !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng)
    && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180 && !(p.lat === 0 && p.lng === 0);
}

// Australia, roughly, including the island territories. A fix outside this is a bad fix, not a tradie.
function inAustralia(p) {
  return ok(p) && p.lat >= -44 && p.lat <= -9 && p.lng >= 112 && p.lng <= 154;
}

// Minutes away, from straight-line distance. Crude on purpose: a free routing service good enough to beat this
// doesn't exist, and the number is only ever shown next to the real promised arrival time.
function etaMinutes(metres) {
  const T = R.C().tracking;
  if (metres == null) return null;
  const km = (metres * T.roadFactor) / 1000;
  return Math.max(1, Math.round((km / T.urbanKph) * 60));
}

// ---------------------------------------------------------------- geocoding
let geocoder = null;
function setGeocoder(g) { geocoder = g; }

// OpenStreetMap's Nominatim. Their usage policy wants a real identifying User-Agent, one request at a time, and
// results cached rather than re-requested, so: one call per job, ever, and the answer is written to the job row.
async function nominatim(address) {
  const url = "https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=au&q=" + encodeURIComponent(address);
  const ctl = new AbortController();
  const bail = setTimeout(() => ctl.abort(), 6000);
  try {
    const r = await fetch(url, {
      signal: ctl.signal,
      headers: { "User-Agent": "WizzRepairs/1.0 (+https://wizzrepairs.com)", "Accept-Language": "en-AU" },
    });
    if (!r.ok) return null;
    const hits = await r.json();
    const hit = Array.isArray(hits) && hits[0];
    if (!hit) return null;
    const p = { lat: Number(hit.lat), lng: Number(hit.lon) };
    return inAustralia(p) ? p : null;
  } catch (_) {
    return null; // a map without a pin beats a failed job update
  } finally {
    clearTimeout(bail);
  }
}

function lookup(address) {
  if (geocoder) return geocoder(address);
  const name = (process.env.GEOCODER || "nominatim").toLowerCase();
  if (name === "none") return Promise.resolve(null);
  return nominatim(address);
}

/*
  The job's coordinates, geocoded on first need and then kept. `geocoded_at` is stamped either way so a address
  that can't be found isn't retried on every single position ping.
*/
async function jobPoint(job) {
  if (ok({ lat: job.lat, lng: job.lng })) return { lat: job.lat, lng: job.lng };
  if (job.geocoded_at || !job.address) return null;
  const p = await lookup(job.address);
  await db.q("update jobs set lat = $2, lng = $3, geocoded_at = now() where id = $1", [job.id, p ? p.lat : null, p ? p.lng : null]);
  return p;
}

module.exports = { metresBetween, etaMinutes, inAustralia, ok, jobPoint, setGeocoder };
