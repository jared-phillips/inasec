/*
  Click-through of both apps, end to end, in a simulated browser (jsdom) against the real API and a real Postgres.
  Tradie applies -> ops approves in the sheet -> payouts -> online. Customer books -> tradie offers -> customer pays the hold ->
  tradie arrives, quotes -> customer approves -> tradie completes -> customer confirms -> tradie sees the payout.
*/
const test = require("node:test");
const assert = require("node:assert");
const { makeDb, fakeStripe, client, phoneSignIn } = require("./helpers/harness");
const { openApp } = require("./helpers/ui");

process.env.WR_IGNORE_HOURS = "1";
process.env.WR_OPEN_TERRITORIES = "1";
process.env.WR_BAND = "standard"; // prices fixed at the day rate: plumber $180, tradie gets $126 on the default 30% card
process.env.WR_FORCE_LIVE = "1"; // the launch flags in config.js are off; tests exercise the live code
process.env.OPS_SHARED_SECRET = "x".repeat(40);
process.env.APP_URL = "https://inasec.com.au";
process.env.AUTH_SECRET = "test-secret-" + "a".repeat(32);
const OPS = "x".repeat(40);

test("customer and tradie apps work together end to end", { timeout: 90000 }, async () => {
  const pool = await makeDb();
  const db = require("../api/_lib/db"); db.setPool(pool);
  const texts = [];
  require("../api/_lib/sms").setSender(async (to, body) => { texts.push({ to, body }); });
  const S = fakeStripe(); require("../api/_lib/pay").setStripe(S);
  const api = client(require("../api/v1"));
  const signIn = phoneSignIn(api, texts);
  const TRADIE = await signIn("+61400000010"), CUST = await signIn("+61400000001");

  // ---------- tradie applies in the app
  const T = await openApp("app/pro.html", { api, S, phone: "+61400000010", token: TRADIE });
  await T.until(() => T.screen() === "welcome", "welcome");
  T.click("#signin");
  await T.until(() => T.screen() === "apply", "apply form");
  const f = (n, v) => T.type(T.$(`#ap-form [name="${n}"]`), v);
  f("first_name", "Sam"); f("last_name", "Reyes"); f("email", "sam@example.com"); f("business_name", "Sam Plumbing"); f("abn", "51 824 753 556"); f("business_type", "Sole trader");
  T.click("#ap-next");
  await T.until(() => !T.$('.ap-panel[data-step="1"]').hidden, "step 2");
  T.click(T.$('#ap-trades input[value="plumber"]')); f("vehicle", "White HiAce, CXY82K");
  T.click("#ap-next");
  await T.until(() => !T.$('.ap-panel[data-step="2"]').hidden, "step 3");
  f("licence_type", "Contractor"); f("licence_number", "312447C"); f("licence_expiry", "2027-06-30"); f("insurer", "QBE"); f("insurance_cover", "$10M"); f("insurance_expiry", "2027-03-01");
  T.click("#ap-next");
  assert.match(T.$("#ap-err").textContent, /Upload/, "documents required");
  for (const kind of ["licence", "insurance", "id"]) {
    const inp = T.$(`.ap-panel .upload-row[data-kind="${kind}"] input`);
    Object.defineProperty(inp, "files", { value: [new T.w.File(["x"], kind + ".jpg", { type: "image/jpeg" })] });
    inp.dispatchEvent(new T.w.Event("change", { bubbles: true }));
  }
  await T.until(() => T.d.querySelectorAll(".ap-panel .upload-row.done").length === 3, "uploads");
  T.click("#ap-next");
  await T.until(() => !T.$('.ap-panel[data-step="3"]').hidden, "step 4");
  ["code_of_conduct", "on_platform", "terms"].forEach((n) => T.click(T.$(`#ap-form [name="${n}"]`)));
  T.click("#ap-next");
  await T.until(() => T.screen() === "pending", "pending checklist");
  assert.match(T.$("#pd-list").textContent, /Documents uploaded/);
  const tr = await db.one("select * from tradies");
  assert.deepStrictEqual(tr.docs_received.sort(), ["id", "insurance", "licence"]);
  assert.deepStrictEqual(tr.postcodes, [], "whole zone selected = no postcode limit");

  // ---------- ops approves in the sheet; the portal opens, with payouts still to do
  await api("POST", "ops/action", { action: "tradie_status", tradie_id: tr.id, status: "active" }, OPS);
  T.click("#pd-refresh");
  await T.until(() => T.screen() === "home", "approval alone opens the portal");
  assert.ok(!T.$("#payouts-nudge").hidden, "with payouts as the one thing left to do");
  assert.ok(T.$("#online").disabled, "and going online not yet possible");
  assert.ok(T.$("#push-nudge").hidden, "one ask at a time");
  T.click("#payouts-nudge");
  await T.until(() => S.accountsCreated || Object.keys(S.accounts).some((k) => k.startsWith("acct_")), "stripe account");
  const acct = (await db.one("select stripe_account_id from tradies")).stripe_account_id;
  S.accounts[acct].payouts_enabled = true;
  // The app notices payouts finishing on its own, without the tradie doing anything.
  await T.until(() => T.screen() === "home" && !T.$("#online").disabled, "payouts done, the switch frees up");
  assert.ok(T.$("#payouts-nudge").hidden, "and the prompt goes away");
  T.click("#online");
  await T.until(() => T.$("#online").getAttribute("aria-pressed") === "true", "online");

  // ---------- customer books
  const Cu = await openApp("app/index.html", { api, S, phone: "+61400000001", token: CUST });
  await Cu.until(() => Cu.screen() === "home" && Cu.$("#tiles [data-trade]"), "customer home");
  assert.ok(Cu.$("#home-next").disabled, "Next waits until something is chosen");
  Cu.click('#tiles [data-trade="plumber"]');
  assert.strictEqual(Cu.screen(), "home", "choosing a trade doesn't jump ahead");
  assert.strictEqual(Cu.$('#tiles [data-trade="plumber"]').getAttribute("aria-checked"), "true");
  Cu.click("#home-next");
  await Cu.until(() => Cu.screen() === "issue", "issue");
  // Pick a time shows a day and window picker
  Cu.click(Cu.$('input[name="when"][value="schedule"]')); Cu.$('input[name="when"][value="schedule"]').dispatchEvent(new Cu.w.Event("change"));
  assert.ok(!Cu.$("#sched").hidden && Cu.$("#sched-day").options.length > 0, "time picker shown");
  Cu.click(Cu.$('input[name="when"][value="now"]')); Cu.$('input[name="when"][value="now"]').dispatchEvent(new Cu.w.Event("change"));
  assert.ok(Cu.$("#sched").hidden, "and hidden again for now");
  Cu.click('[data-next="details"]');
  Cu.type("#addr", "12 Arden St, Coogee NSW 2034"); Cu.type("#access", "Side gate"); Cu.type("#name", "Jane"); Cu.type("#mobile", "0400000001");
  Cu.click("#send");
  await Cu.until(() => Cu.screen() === "offers", "waiting for offers");

  // ---------- tradie offers
  await T.until(() => T.$("#offers [data-offer]"), "job offer on tradie home");
  T.click(T.$("#offers [data-offer]"));
  await T.until(() => T.screen() === "offer", "offer screen");
  assert.match(T.$("#earn").textContent, /Standard rate\$180\.00You get\$126\.00/, "plumber day rate $180, less 30% on the default card");
  T.click(T.$('#eta-pick input[value="45"]')); T.$("#eta-pick").dispatchEvent(new T.w.Event("change"));
  assert.match(T.$("#earn").textContent, /You get\$126\.00/, "arrival time no longer changes the price");
  T.click(T.$('#eta-pick input[value="20"]')); T.$("#eta-pick").dispatchEvent(new T.w.Event("change"));
  T.click("#send-offer");
  await T.until(() => T.screen() === "home" && !T.$("#sent-box").hidden, "offer sent");

  // ---------- customer chooses and pays
  await Cu.until(() => Cu.$("#offer-list [data-choose]"), "offer card");
  assert.match(Cu.$("#offer-list").textContent, /\$186\.99/, "total incl. booking fee ($180 day rate + $6.99)");
  Cu.click(Cu.$("#offer-list [data-choose]"));
  await Cu.until(() => Cu.screen() === "pay" && !Cu.$("#book").disabled, "pay screen ready");
  assert.match(Cu.$("#pay-element").textContent, /card form/);
  Cu.click("#book");
  await Cu.until(() => Cu.screen() === "track", "tracking");

  // ---------- tradie runs the job
  await T.until(() => T.screen() === "job", "tradie jumps to the job");
  assert.strictEqual(T.$("#j-addr").textContent, "12 Arden St, Coogee NSW 2034");
  assert.ok(!/61400000001/.test(T.d.body.innerHTML), "the customer's number is nowhere on the tradie's screen");
  // Message the customer through the app
  T.click("#j-msg");
  await T.until(() => T.screen() === "chat", "tradie chat");
  T.type("#chat-in", "On my way shortly");
  T.$("#chat-form").dispatchEvent(new T.w.Event("submit", { cancelable: true }));
  await T.until(() => /On my way shortly/.test(T.$("#chat-list").textContent), "message shows");
  await Cu.until(() => !Cu.$("#msg-badge").hidden, "customer sees an unread message");
  Cu.click(Cu.$('[data-act="msg"]'));
  await Cu.until(() => Cu.screen() === "chat" && /On my way shortly/.test(Cu.$("#chat-list").textContent), "customer chat");
  Cu.click(Cu.$('[data-screen="chat"] [data-back]'));
  await Cu.until(() => Cu.screen() === "track", "back to tracking");
  T.click(T.$('[data-screen="chat"] [data-to="job"]'));
  await T.until(() => T.screen() === "job", "back to the job");
  T.click("#primary"); // on my way
  await Cu.until(() => /on the way/.test(Cu.$("#t-h").textContent), "customer sees on the way");
  await T.until(() => T.$("#primary").textContent === "I've arrived" && !T.$("#primary").disabled, "arrive button");
  // No geolocation in jsdom, which is the same situation as a tradie whose phone can't or won't share it:
  // say so plainly, show no map, and leave the job itself working.
  assert.ok(!T.$("#loc-why").hidden, "told why there's no map");
  assert.match(T.$("#loc-why").textContent, /arrival time/, "and that the customer still sees the arrival time");
  assert.ok(T.$("#j-map").hidden && T.$("#loc-ask").hidden, "no map and no pointless permission prompt");
  assert.strictEqual(Cu.$("#t-map").hidden, true, "and nothing on the customer's map either");
  T.click("#primary");
  await T.until(() => T.$("#primary").textContent === "Job complete" && !T.$("#j-repair").hidden, "on site: repair work is between them");
  assert.ok(!T.$("#no-access").hidden, "can't-get-in is offered");
  T.w.confirm = () => true;
  T.click("#primary");
  await T.until(() => T.screen() === "done", "done screen");
  assert.match(T.$("#d-lines").textContent, /You get\$126\.00/, "180 less 30%");

  // ---------- customer confirms
  await Cu.until(() => Cu.screen() === "confirm", "confirm screen");
  assert.match(Cu.$("#receipt").textContent, /Charged by InaSec\$186\.99/, "the call-out total only");
  Cu.click(Cu.$('#stars [data-s="5"]'));
  Cu.click("#confirm");
  await Cu.until(() => Cu.screen() === "final", "final");

  // ---------- tradie sees the money
  T.click("#d-back");
  T.click(T.$('[data-screen="home"] [data-tab="earnings"]'));
  await T.until(() => T.screen() === "earnings" && /Paid/.test(T.$("#e-list").textContent), "earnings list");
  assert.strictEqual(S.transfers.reduce((s, t) => s + t.amount, 0), 12600);

  const errs = T.errors.concat(Cu.errors).filter((e) => !/Could not load|navigation|not implemented/i.test(e));
  assert.deepStrictEqual(errs, [], "no script errors");
  T.close(); Cu.close(); await pool.end();
});

test("a tradie can stop part way through applying and get the form back", { timeout: 60000 }, async () => {
  const pool = await makeDb();
  const db = require("../api/_lib/db"); db.setPool(pool);
  const texts = [];
  require("../api/_lib/sms").setSender(async (to, body) => { texts.push({ to, body }); });
  require("../api/_lib/pay").setStripe(fakeStripe());
  const api = client(require("../api/v1"));
  const TOKEN = await phoneSignIn(api, texts)("+61400000020");

  // ---------- fills in the first screen, then stops
  let T = await openApp("app/pro.html", { api, S: fakeStripe(), phone: "+61400000020", token: TOKEN });
  await T.until(() => T.screen() === "welcome", "welcome");
  T.click("#signin");
  await T.until(() => T.screen() === "apply", "apply form");
  const f = (n, v) => T.type(T.$(`#ap-form [name="${n}"]`), v);
  f("first_name", "Dana"); f("last_name", "Okafor"); f("email", "dana@example.com");
  f("business_name", "Okafor Electrical"); f("abn", "51 824 753 556"); f("business_type", "Company");
  T.click("#ap-next");
  await T.until(() => !T.$('.ap-panel[data-step="1"]').hidden, "step 2");
  T.click(T.$('#ap-trades input[value="electrician"]'));
  T.click("#ap-later");
  await T.until(() => T.screen() === "welcome", "back to welcome, saved");
  assert.strictEqual(T.$("#signin").textContent, "Finish your application", "the way back in is obvious");
  T.close();

  // ---------- comes back later, on a different device
  T = await openApp("app/pro.html", { api, S: fakeStripe(), phone: "+61400000020", token: TOKEN });
  await T.until(() => T.screen() === "welcome", "welcome again");
  T.click("#signin");
  await T.until(() => T.screen() === "apply", "apply form again");
  assert.strictEqual(T.$('#ap-form [name="first_name"]').value, "Dana", "what they typed is still there");
  assert.strictEqual(T.$('#ap-form [name="business_name"]').value, "Okafor Electrical");
  assert.strictEqual(T.$('#ap-form [name="abn"]').value, "51 824 753 556");
  assert.ok(T.$('#ap-trades input[value="electrician"]').checked, "their trade is still ticked");
  assert.ok(!T.$('.ap-panel[data-step="1"]').hidden, "and they resume on the step they stopped at");
  // Agreements are never carried over: they tick those when they actually apply.
  assert.ok(!T.$('#ap-form [name="terms"]').checked);

  const errs = T.errors.filter((e) => !/Could not load|navigation|not implemented/i.test(e));
  assert.deepStrictEqual(errs, [], "no script errors");
  T.close(); await pool.end();
});

test("a tradie can skip setup, use their account, and finish payouts before approval", { timeout: 60000 }, async () => {
  const pool = await makeDb();
  const db = require("../api/_lib/db"); db.setPool(pool);
  const texts = [];
  require("../api/_lib/sms").setSender(async (to, body) => { texts.push({ to, body }); });
  const S = fakeStripe();
  require("../api/_lib/pay").setStripe(S);
  const api = client(require("../api/v1"));
  const TOKEN = await phoneSignIn(api, texts)("+61400000030");
  const r = await api("POST", "tradie/apply", { first_name: "Sam", last_name: "Ng", email: "sam@example.com", business_name: "Ng Plumbing",
    abn: "51824753556", licence_number: "412447C", trades: ["plumber"], postcodes: [], vehicle: "Ute", terms: true, code_of_conduct: true, on_platform: true }, TOKEN);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));

  const T = await openApp("app/pro.html", { api, S, phone: "+61400000030", token: TOKEN });
  await T.until(() => T.screen() === "welcome", "welcome");
  T.click("#signin");
  await T.until(() => T.screen() === "pending", "setup checklist first");
  assert.match(T.$("#pd-list").textContent, /Approved by our team/);
  assert.doesNotMatch(T.$("#pd-list").textContent, /Onboarding call/, "the call is no longer a step");
  assert.ok(T.$("#pd-skip"), "setup can be skipped");

  T.click("#pd-skip");
  await T.until(() => T.screen() === "home", "skipping opens their account");
  assert.ok(!T.$("#setup-nudge").hidden, "approval still to come is shown");
  assert.ok(!T.$("#payouts-nudge").hidden, "and payouts can be set up now");
  assert.ok(T.$("#online").disabled, "but they can't go online yet");

  // Payouts finish before approval: the account knows, but still waits for us.
  T.click("#payouts-nudge");
  await T.until(() => Object.keys(S.accounts).some((k) => k.startsWith("acct_")), "stripe account");
  const t = await db.one("select * from tradies");
  S.accounts[t.stripe_account_id].payouts_enabled = true;
  await T.until(() => T.screen() === "home" && T.$("#payouts-nudge").hidden, "payouts noticed without a tap");
  assert.ok(T.$("#online").disabled, "still waiting on approval");

  // We approve: the switch frees up by itself.
  await api("POST", "ops/action", { action: "tradie_status", tradie_id: t.id, status: "active" }, OPS);
  await T.until(() => !T.$("#online").disabled && T.$("#setup-nudge").hidden, "approval opens going online");
  T.close();
});
