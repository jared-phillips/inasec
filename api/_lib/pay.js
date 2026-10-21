/*
  Stripe (server side only). Separate charges and transfers:
   - The customer pays WizzRepairs (call-out hold at booking, quote work when approved).
   - When the job is confirmed, WizzRepairs transfers the tradie's share to their Stripe Express account.
   - Stripe pays the tradie's bank automatically.
  Env: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PUBLISHABLE_KEY (sent to the browser).
*/
let client = null;
function stripe() {
  if (client) return client;
  if (!process.env.STRIPE_SECRET_KEY) throw new Error("STRIPE_SECRET_KEY is not set");
  client = require("stripe")(process.env.STRIPE_SECRET_KEY, { maxNetworkRetries: 2 });
  return client;
}
function setStripe(s) { client = s; }
module.exports = { stripe, setStripe };
