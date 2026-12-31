// Tests always use the separate "test" schema and never send real email or payments.
Object.assign(process.env, { DB_SCHEMA: "test", SMTP_USER: "", SMTP_APP_PASSWORD: "", RAZORPAY_KEY_ID: "", RAZORPAY_KEY_SECRET: "", RAZORPAY_WEBHOOK_SECRET: "test-secret", WEB_URL: "http://localhost:5174", SCHOOL_WEB_URL: "http://localhost:5173" });
const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const prisma = require("../src/config/prisma");
const app = require("../src/app");
const { sha256 } = require("../src/lib/util");

const run = crypto.randomBytes(4).toString("hex");
let n = 0;
const unique = () => `${run}${++n}`;
const phone = () => `9${crypto.randomInt(100_000_000, 999_999_999)}`;
let base;
let server;
const PASSWORD = "Correct-horse-42";

async function start() {
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}/api`;
}
async function stop() {
  await new Promise((r) => setTimeout(r, 800)); // lets background emails finish
  server.closeAllConnections();
  server.close();
  await prisma.$disconnect();
}
async function call(method, path, body, cookie, headers = {}) {
  const raw = Buffer.isBuffer(body);
  const res = await fetch(base + path, { method, headers: { ...(cookie ? { cookie } : {}), ...(body && !raw ? { "content-type": "application/json" } : {}), ...headers }, body: raw ? body : body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, cookie: res.headers.get("set-cookie")?.split(";")[0] };
}
const hash = bcrypt.hash(PASSWORD, 4);
/** Makes a team member who is already signed in. */
async function user(roles, extra = {}) {
  const id = unique();
  const u = await prisma.platformUser.create({ data: { name: `${roles[0]} ${id}`, email: `${id}@team.test`, phone: phone(), roles, status: "ACTIVE", passwordHash: await hash, ...extra } });
  const token = crypto.randomBytes(16).toString("hex");
  await prisma.session.create({ data: { userId: u.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000), reauthAt: new Date() } });
  const c = (m) => (path, body, headers) => call(m, path, body, `sa_session=${token}`, headers);
  return { ...u, get: c("GET"), post: c("POST"), put: c("PUT"), patch: c("PATCH"), del: c("DELETE") };
}
const schoolBody = (extra = {}) => {
  const id = unique();
  return { name: `School ${id}`, type: "K-12", board: "CBSE", address: "1 Main Road", city: `City ${id}`, state: "Rajasthan", phone: phone(), email: `${id}@school.test`, approxStudents: 200, approxStaff: 20, admin: { name: "Asha Admin", email: `${id}@admin.test`, phone: phone() }, consentBy: "Asha Admin", consent: true, ...extra };
};
const ok = (r, status = 200) => { if (r.status !== status) throw new Error(`Expected ${status}, got ${r.status}: ${JSON.stringify(r.data)}`); return r.data; };
const PDF = Buffer.from("%PDF-1.4 test");
async function verifiedSchool(admin) {
  const s = ok(await admin.post("/schools", schoolBody()));
  await Promise.all(["Registration certificate", "Signatory ID"].map(async (t) => ok(await admin.post(`/schools/${s.id}/documents?type=${encodeURIComponent(t)}&name=a.pdf`, PDF))));
  const full = ok(await admin.get(`/schools/${s.id}`));
  await Promise.all(full.documents.map(async (d) => ok(await admin.post(`/schools/${s.id}/documents/${d.id}`, { approve: true }))));
  ok(await admin.post(`/schools/${s.id}/verify`, { approve: true }));
  return s.id;
}
async function plans() {
  await prisma.plan.updateMany({ where: { status: "DRAFT", key: { in: ["starter", "standard", "premium"] } }, data: { status: "PUBLISHED" } });
  const rows = await prisma.plan.findMany();
  return Object.fromEntries(rows.map((p) => [p.key, p.id]));
}
const pay = async (finance, schoolId, amount, extra = {}) => {
  const p = ok(await finance.post("/payments", { schoolId, amount, method: "BANK", reference: `UTR${unique()}`, receivedAt: new Date(Date.now() - 60_000), ...extra }));
  ok(await finance.post(`/payments/${p.id}/verify`, { approve: true }));
  return p.id;
};
module.exports = { prisma, start, stop, call, user, schoolBody, verifiedSchool, plans, pay, ok, unique, PASSWORD, PDF };
