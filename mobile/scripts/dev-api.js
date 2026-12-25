/*
  A throwaway InaSec API on this computer, for trying the app without touching the real database, Stripe or SMS.
    node mobile/scripts/dev-api.js            (after `npm install` in the repo root)
  Then, in mobile/:  EXPO_PUBLIC_API_BASE=http://<this computer's IP>:4000/api/v1 npx expo start
  Sign-in codes fill themselves in. Everything is forgotten when it stops.
*/
const http = require("http"), path = require("path");
const root = path.join(__dirname, "..", "..");
const { makeDb, fakeStripe } = require(path.join(root, "tests/helpers/harness"));

async function start({ port = 4000, origins = "http://localhost:8081" } = {}) {
  Object.assign(process.env, { WR_FORCE_LIVE: "1", WR_IGNORE_HOURS: "1", GEOCODER: "none", DEV_CONSOLE: "1", OPS_SHARED_SECRET: "x".repeat(40),
    AUTH_SECRET: "local-only-" + "a".repeat(32), APP_URL: "http://localhost:" + port, CORS_ORIGINS: origins });
  const lib = (n) => require(path.join(root, "api/_lib", n));
  lib("db").setPool(await makeDb());
  const stripe = fakeStripe(); lib("pay").setStripe(stripe);
  const files = {};   // path -> size
  lib("docs").setStorage({
    list: async (ref) => Object.keys(files).filter((p) => p.startsWith(ref + "/")).map((p) => ({ name: p.split("/").pop(), id: p, created_at: new Date().toISOString() })),
    remove: async (paths) => paths.forEach((p) => delete files[p]),
    signedWrite: async (p) => `http://localhost:${port}/storage/${p}`,
    stampPurged: async () => {}, audit: async () => {},
  });
  const v1 = require(path.join(root, "api/v1")), upload = require(path.join(root, "api/upload-url"));
  const server = http.createServer(async (req, res) => {
    if (req.url.startsWith("/storage/")) {
      res.setHeader("Access-Control-Allow-Origin", "*"); res.setHeader("Access-Control-Allow-Headers", "*"); res.setHeader("Access-Control-Allow-Methods", "PUT, OPTIONS");
      if (req.method !== "PUT") { res.statusCode = 204; return res.end(); }
      let n = 0; for await (const c of req) n += c.length;
      files[req.url.slice(9)] = n; return res.end("{}");
    }
    if (req.url.startsWith("/api/upload-url")) {   // the small helpers Vercel adds
      res.status = (s) => { res.statusCode = s; return res; }; res.json = (b) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(b)); return res; };
      if (req.method === "POST") { let s = ""; for await (const c of req) s += c; req.body = JSON.parse(s || "{}"); }
      return upload(req, res);
    }
    if (req.url.startsWith("/api/v1")) return v1(req, res);
    res.statusCode = 404; res.end();
  });
  await new Promise((r) => server.listen(port, r));
  return { server, stripe, files, db: lib("db") };
}
module.exports = { start };
if (require.main === module) start().then(() => console.log("InaSec dev API on http://localhost:4000/api/v1"));
