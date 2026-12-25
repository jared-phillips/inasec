/* The throwaway API for trying the native app on a real phone (mobile/scripts/dev-api.js). */
const test = require("node:test");
const assert = require("node:assert");
const http = require("http");
const { start } = require("../mobile/scripts/dev-api");

let dev, port;
const LAN = "192.168.0.112:4000";   // what a phone on the same wifi would call it
function call(method, path, { body, token, type = "application/json" } = {}) {
  return new Promise((done, fail) => {
    const r = http.request({ port, method, path, headers: { Host: LAN, "Content-Type": type, ...(token ? { Authorization: "Bearer " + token } : {}) } }, (res) => {
      let s = ""; res.on("data", (c) => { s += c; }); res.on("end", () => done({ status: res.statusCode, type: res.headers["content-type"], text: s }));
    });
    r.on("error", fail); r.end(body && (typeof body === "string" ? body : JSON.stringify(body)));
  });
}

test.before(async () => { dev = await start({ port: 0 }); port = dev.server.address().port; });
test.after(() => { dev.server.close(); });

test("a phone gets upload links it can reach, and the upload lands", async () => {
  const { dev_code: code } = JSON.parse((await call("POST", "/api/v1/auth/start", { body: { phone: "0400000001" } })).text);
  const { token } = JSON.parse((await call("POST", "/api/v1/auth/verify", { body: { phone: "0400000001", code } })).text);
  for (const kind of ["licence", "insurance", "id"]) {
    const r = await call("POST", "/api/upload-url", { token, body: { kind, type: "image/jpeg", size: 5 } });
    assert.strictEqual(r.status, 200, r.text);
    const url = new URL(JSON.parse(r.text).url);
    assert.strictEqual(url.host, LAN);
    assert.strictEqual((await call("PUT", url.pathname, { body: "photo", type: "image/jpeg" })).status, 200);
  }
  assert.deepStrictEqual(Object.values(dev.files), [5, 5, 5]);
});

test("the pages the app opens are served, and nothing else from the repo", async () => {
  for (const p of ["/tradie-terms.html", "/privacy.html", "/app/return.html?bank=done"]) {
    const r = await call("GET", p);
    assert.strictEqual(r.status, 200, p); assert.match(r.type, /text\/html/); assert.ok(r.text.length > 200);
  }
  for (const p of ["/package.json", "/api/_lib/auth.js", "/assets/../package.json", "/assets/%2e%2e/package.json", "/.env"]) assert.strictEqual((await call("GET", p)).status, 404, p);
});
