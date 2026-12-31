const crypto = require("node:crypto");
const env = require("../config/env");
const { fail } = require("../lib/util");

async function call(method, path, body) {
  if (!env.hasRazorpay) fail(409, "Razorpay keys are not set in .env.local");
  const res = await fetch(`https://api.razorpay.com/v1${path}`, {
    method,
    headers: { Authorization: `Basic ${Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString("base64")}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  }).catch(() => fail(502, "Could not reach Razorpay. Please try again."));
  const data = await res.json().catch(() => ({}));
  if (!res.ok) fail(502, `Razorpay: ${data.error?.description ?? `error ${res.status}`}`);
  return data;
}

const createLink = ({ amount, reference, description, name, email, phone }) =>
  call("POST", "/payment_links", {
    amount, currency: "INR", accept_partial: false, reference_id: reference, description,
    customer: { name, email, contact: phone }, notify: { sms: false, email: false }, reminder_enable: false,
  });
const getLink = (id) => call("GET", `/payment_links/${encodeURIComponent(id)}`);
const cancelLink = (id) => call("POST", `/payment_links/${encodeURIComponent(id)}/cancel`);
const refund = (paymentId, amount, note) => call("POST", `/payments/${encodeURIComponent(paymentId)}/refund`, { amount, notes: { reason: note.slice(0, 200) } });
const listPayments = (from, to, skip = 0) => call("GET", `/payments?from=${Math.floor(from / 1000)}&to=${Math.floor(to / 1000)}&count=100&skip=${skip}`);
const test = () => call("GET", "/payments?count=1");

function validWebhook(rawBody, signature) {
  if (!env.RAZORPAY_WEBHOOK_SECRET || !signature) return false;
  const expected = crypto.createHmac("sha256", env.RAZORPAY_WEBHOOK_SECRET).update(rawBody).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { createLink, getLink, cancelLink, refund, listPayments, test, validWebhook };
