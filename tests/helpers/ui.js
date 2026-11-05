/*
  Runs the real customer and tradie apps (HTML + JS) in jsdom against the real API router.
  Only lib/live.js (the sign-in sheet and Stripe.js, which loads from Stripe's CDN) is swapped for a stand-in
  with the same interface. The token it uses is a real one, minted by the real sign-in route.
*/
const fs = require("fs"), path = require("path");
const { JSDOM, ResourceLoader, VirtualConsole } = require("jsdom");
const root = path.join(__dirname, "..", "..");

function fakeLive(win, api, S, phone, authToken, speed) {
  let user = null, pending = null;
  const token = () => (user ? authToken : null);
  return {
    init: async () => user,
    user: () => user,
    token: async () => token(),
    http: async (method, p, body) => {
      const r = await api(method, p, body, token());
      if (r.status !== 200) { const e = new Error((r.body && r.body.message) || "error"); e.code = r.body && r.body.error; e.status = r.status; e.data = r.body; throw e; }
      return r.body;
    },
    signIn: async () => { user = { phone: phone }; return user; },
    signOut: async () => { user = null; },
    e164: (v) => v,
    enablePush: async () => "unsupported",
    pushState: () => "unsupported",
    config: async () => ({}),
    every: (ms, fn) => { let stop = false; const loop = async () => { if (stop || win.__closed) return; try { await fn(); } catch (_) {} if (!stop && !win.__closed) win.setTimeout(loop, speed); }; loop(); return () => { stop = true; }; },
    stripe: async () => ({
      elements: ({ clientSecret }) => { pending = Object.values(S.intents).find((pi) => pi.client_secret === clientSecret); return { create: () => ({ mount: (el) => { el.innerHTML = "<div>card form</div>"; } }) }; },
      confirmPayment: async () => { S.authorise(pending.id); return { paymentIntent: { id: pending.id } }; },
      handleNextAction: async ({ clientSecret }) => { const pi = Object.values(S.intents).find((x) => x.client_secret === clientSecret); S.authorise(pi.id); return { paymentIntent: pi }; },
    }),
  };
}

async function openApp(file, { api, S, phone, token, speed = 150 }) {
  class Loader extends ResourceLoader {
    fetch(url) {
      if (/assets\/js\/config\.js/.test(url)) {
        const src = fs.readFileSync(path.join(root, "assets/js/config.js"), "utf8").replace("tradieLive: false,", "tradieLive: true,").replace("customerLive: false,", "customerLive: true,");
        return Promise.resolve(Buffer.from(src));
      }
      if (/lib\/live\.js/.test(url)) return Promise.resolve(Buffer.from("/* replaced in tests */"));
      if (/^file:/.test(url)) return super.fetch(url);
      return Promise.resolve(Buffer.from(""));
    }
  }
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errors.push(e.message + (e.detail ? " " + (e.detail.stack || e.detail) : "")));
  vc.on("error", (e) => errors.push(String(e)));
  const html = fs.readFileSync(path.join(root, file), "utf8");
  const dom = new JSDOM(html, {
    url: "file://" + path.join(root, file), runScripts: "dangerously", resources: new Loader(), pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(win) {
      win.confirm = () => true;
      win.alert = () => {};
      win.scrollTo = () => {};
      win.HTMLElement.prototype.scrollIntoView = function () {};
      Object.defineProperty(win, "TT_live", { configurable: true, get: () => win.__live, set: () => {} });
      win.__live = fakeLive(win, api, S, phone, token, speed);
      win.fetch = async (url, o) => {  // only document uploads use fetch directly
        if (/upload-url/.test(url)) return { ok: true, json: async () => ({ url: "https://storage.test/put", path: "x" }) };
        if (/storage\.test/.test(url)) return { ok: true, json: async () => ({}) };
        throw new Error("unexpected fetch " + url);
      };
      win.crypto.randomUUID = () => "11111111-2222-4333-8444-555555555555";
    },
  });
  await new Promise((r) => dom.window.addEventListener("load", r));
  const w = dom.window, d = w.document;
  const $ = (s) => d.querySelector(s);
  const $$ = (s) => [...d.querySelectorAll(s)];
  const screen = () => { const s = [...d.querySelectorAll(".screen")].find((x) => !x.hidden); return s && s.getAttribute("data-screen"); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function until(fn, what, ms = 6000) {
    const end = Date.now() + ms;
    while (Date.now() < end) { try { if (fn()) return; } catch (_) {} await sleep(50); }
    throw new Error("Timed out waiting for " + what + ". Screen: " + screen() + ". Toast: " + ($("#toast-t") || {}).textContent + " " + ($("#toast-b") || {}).textContent + (errors.length ? "\nErrors: " + errors.join("\n") : ""));
  }
  const click = (s) => { const el = typeof s === "string" ? $(s) : s; if (!el) throw new Error("No element " + s); el.click(); };
  const type = (s, v) => { const el = typeof s === "string" ? $(s) : s; el.value = v; el.dispatchEvent(new w.Event("input", { bubbles: true })); el.dispatchEvent(new w.Event("change", { bubbles: true })); };
  return { dom, w, d, $, $$, screen, until, click, type, sleep, errors, close: () => { w.__closed = true; w.close(); } };
}

module.exports = { openApp };
