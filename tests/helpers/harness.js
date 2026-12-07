/*
  Test harness: a real Postgres (PGlite, in process), a fake Stripe that behaves like the real API for the calls we make,
  real phone sign-in (codes captured from a recording SMS sender) and a recording push sender. No network.
*/
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..", "..");

async function makeDb() {
  const { PGlite } = require("@electric-sql/pglite");
  const pg = new PGlite();
  await pg.exec(fs.readFileSync(path.join(root, "api/_lib/schema.sql"), "utf8"));
  let chain = Promise.resolve();
  // node-postgres-like pool over one PGlite connection. Transactions are serialised so tests can't interleave them.
  const run = (text, params) => pg.query(text, params || []);
  const pool = {
    query: run,
    connect: async () => {
      let release;
      const ready = chain; chain = new Promise((r) => (release = r)); await ready;
      return { query: run, release: () => release() };
    },
    end: () => pg.close(),
    _pg: pg,
  };
  return pool;
}

function fakeStripe() {
  let n = 0;
  const id = (p) => `${p}_${++n}`;
  const S = { intents: {}, transfers: [], refunds: [], accounts: {}, reversals: [], customers: [], declineNext: null, authNext: false };
  const err = (code, msg, raw) => Object.assign(new Error(msg), { type: "StripeCardError", code, raw });
  S.customers = { create: async (o) => ({ id: id("cus"), ...o }) };
  S.paymentIntents = {
    create: async (o) => {
      const pi = { id: id("pi"), object: "payment_intent", amount: o.amount, currency: o.currency, customer: o.customer, metadata: o.metadata || {},
        capture_method: o.capture_method || "automatic", payment_method: o.payment_method || null, client_secret: "secret_" + n, status: "requires_payment_method",
        latest_charge: null, amount_received: 0 };
      S.intents[pi.id] = pi;
      if (o.confirm) {
        if (S.authNext) { S.authNext = false; pi.status = "requires_action"; throw err("authentication_required", "auth needed", { payment_intent: pi }); }
        if (S.declineNext) { S.declineNext = null; pi.status = "requires_payment_method"; throw err("card_declined", "declined", { payment_intent: pi }); }
        pi.status = "succeeded"; pi.latest_charge = id("ch"); pi.amount_received = pi.amount;
      }
      return { ...pi };
    },
    retrieve: async (pid) => ({ ...S.intents[pid] }),
    capture: async (pid, o = {}) => {
      const pi = S.intents[pid];
      if (pi.status !== "requires_capture") throw err("bad_state", "not capturable");
      pi.status = "succeeded"; pi.amount_received = o.amount_to_capture || pi.amount;
      return { ...pi };
    },
    cancel: async (pid) => { const pi = S.intents[pid]; if (pi.status === "succeeded") throw err("bad_state", "already succeeded"); pi.status = "canceled"; return { ...pi }; },
  };
  // What Stripe.js does in the browser when the customer enters a card.
  S.authorise = (pid) => { const pi = S.intents[pid]; pi.status = pi.capture_method === "manual" ? "requires_capture" : "succeeded"; pi.latest_charge = id("ch"); pi.payment_method = id("pm"); if (pi.status === "succeeded") pi.amount_received = pi.amount; };
  S.transfers = Object.assign([], {
    create: async (o) => { const t = { id: id("tr"), ...o }; S.transfers.push(t); return t; },
    createReversal: async (tid) => { S.reversals.push(tid); return { id: id("trr") }; },
  });
  S.refunds = Object.assign([], { create: async (o) => { const r = { id: id("re"), ...o }; S.refunds.push(r); return r; } });
  S.accounts = { create: async (o) => { const a = { id: id("acct"), payouts_enabled: false, ...o }; S.accounts[a.id] = a; return a; },
    retrieve: async (aid) => ({ ...S.accounts[aid] }), createLoginLink: async () => ({ url: "https://connect.stripe.test/login" }) };
  S.accountLinks = { create: async () => ({ url: "https://connect.stripe.test/onboard" }) };
  // Accounts v2 (new connected accounts and their onboarding links). v1 retrieve/login links still read them.
  S.v2 = { core: {
    accounts: {
      create: async (o) => { const a = { id: id("acct"), payouts_enabled: false, ...o }; S.accounts[a.id] = a; return a; },
      // Tests flip payouts_enabled on the stored account; report it the way v2 does (recipient transfers capability).
      retrieve: async (aid) => { const a = await S.accounts.retrieve(aid);
        return { id: aid, configuration: { recipient: { capabilities: { stripe_balance: { stripe_transfers: { status: a.payouts_enabled ? "active" : "pending" } } } } } }; },
    },
    accountLinks: { create: async () => ({ url: "https://connect.stripe.test/onboard" }) },
  } };
  return S;
}

// Calls the real router with a fake request/response.
function client(handler) {
  return async (method, url, body, token) => {
    const req = { method, url: "/api/v1/" + url.replace(/^\//, ""), headers: token ? { authorization: "Bearer " + token, host: "test.local" } : { host: "test.local" }, body: body || (method === "GET" ? undefined : {}) };
    let status = 200, out = "";
    const res = { statusCode: 200, setHeader() {}, end(s) { status = this.statusCode; out = s; } };
    await handler(req, res);
    return { status, body: out ? JSON.parse(out) : null };
  };
}

// Signs in for real: POST auth/start, read the code out of the text we captured, POST auth/verify.
// Tests therefore exercise the same code path production uses.
function phoneSignIn(api, texts) {
  return async (phone) => {
    const start = await api("POST", "auth/start", { phone });
    if (start.status !== 200) throw new Error("auth/start " + start.status + " " + JSON.stringify(start.body));
    const last = texts[texts.length - 1];
    if (!last || last.to !== phone) throw new Error("no code texted to " + phone);
    const code = (last.body.match(/\b(\d{6})\b/) || [])[1];
    if (!code) throw new Error("no 6-digit code in: " + last.body);
    const done = await api("POST", "auth/verify", { phone, code });
    if (done.status !== 200) throw new Error("auth/verify " + done.status + " " + JSON.stringify(done.body));
    return done.body.token;
  };
}

module.exports = { makeDb, fakeStripe, client, phoneSignIn };
