const { describe, test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const h = require("./helper");
before(h.start); after(h.stop);
const { runJobs } = require("../src/services/jobs");
const DAY = 86_400_000;
const inv = (id) => h.prisma.invoice.findUnique({ where: { id } });
const school = (id) => h.prisma.school.findUnique({ where: { id }, include: { subscription: { include: { planVersion: { include: { plan: true } } } } } });

async function paying(key = "starter") {
  const [admin, finance, plans] = await Promise.all([h.user(["ADMIN"]), h.user(["FINANCE"]), h.plans()]);
  const id = await h.verifiedSchool(admin);
  const { invoiceId } = h.ok(await admin.post(`/subscriptions/${id}/assign`, { planId: plans[key], cycle: "MONTHLY" }));
  const first = await inv(invoiceId);
  return { admin, finance, plans, id, first };
}
// These flows use their own schools and people, so they can run side by side.
describe("billing", { concurrency: 4 }, () => {
test("a plan starts only when the invoice is paid", async () => {
  const { finance, id, first } = await paying();
  assert.equal(first.status, "ISSUED");
  assert.match(first.number, /^INV\/\d{4}-\d{2}\/\d{4}$/);
  assert.equal(first.subtotal, 199900);
  assert.equal(first.tax, 35982);
  assert.equal((await school(id)).status, "VERIFIED");
  const reference = `UTR${h.unique()}`;
  const p = h.ok(await finance.post("/payments", { schoolId: id, amount: first.total - 100, method: "BANK", reference, receivedAt: new Date(Date.now() - 1000) }));
  assert.equal((await finance.post("/payments", { schoolId: id, amount: 500, method: "BANK", reference, receivedAt: new Date(Date.now() - 1000) })).status, 409, "a reference is used once");
  h.ok(await finance.post(`/payments/${p.id}/verify`, { approve: true }));
  assert.equal((await inv(first.id)).status, "PARTIAL");
  await h.pay(finance, id, 600);
  const s = await school(id);
  assert.equal((await inv(first.id)).status, "PAID");
  assert.equal(s.status, "ACTIVE");
  assert.equal(s.creditBalance, 500, "extra money is kept as credit");
  const ledger = h.ok(await finance.get(`/ledger/${id}`));
  assert.equal(ledger.closing, -500);
});
test("two people cannot verify one payment twice", async () => {
  const { finance, id, first } = await paying();
  const p = h.ok(await finance.post("/payments", { schoolId: id, amount: first.total, method: "BANK", reference: `UTR${h.unique()}`, receivedAt: new Date(Date.now() - 1000) }));
  const both = await Promise.all([1, 2].map(() => finance.post(`/payments/${p.id}/verify`, { approve: true })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await inv(first.id)).paid, first.total);
});
test("upgrade is prorated and downgrade waits for the cycle end", async () => {
  const { admin, finance, plans, id, first } = await paying();
  await h.pay(finance, id, first.total);
  const up = h.ok(await admin.post(`/subscriptions/${id}/upgrade`, { planId: plans.standard, reason: "Needs timetable" }));
  const u = await inv(up.invoiceId);
  assert.ok(u.subtotal > 290000 && u.subtotal <= 300000, `prorated ${u.subtotal}`);
  assert.equal((await school(id)).subscription.planVersion.plan.key, "starter");
  await h.pay(finance, id, u.total);
  assert.equal((await school(id)).subscription.planVersion.plan.key, "standard");
  await h.prisma.schoolUsage.update({ where: { schoolId: id }, data: { students: 500 } });
  assert.equal((await admin.post(`/subscriptions/${id}/downgrade`, { planId: plans.starter, reason: "Saving money" })).status, 409, "usage is too high");
  await h.prisma.schoolUsage.update({ where: { schoolId: id }, data: { students: 100 } });
  h.ok(await admin.post(`/subscriptions/${id}/downgrade`, { planId: plans.starter, reason: "Saving money" }));
  assert.equal((await school(id)).subscription.planVersion.plan.key, "standard");
});
test("missed renewal: grace, suspension, then payment restores access", async () => {
  const { admin, finance, id, first } = await paying();
  await h.pay(finance, id, first.total);
  await h.prisma.subscription.update({ where: { schoolId: id }, data: { periodEnd: new Date(Date.now() + 5 * DAY) } });
  await runJobs(["renewals"]);
  const renewal = await h.prisma.invoice.findFirst({ where: { schoolId: id, type: "RENEWAL" } });
  assert.equal(renewal.status, "ISSUED");
  await runJobs(["renewals"]);
  assert.equal(await h.prisma.invoice.count({ where: { schoolId: id, type: "RENEWAL" } }), 1, "one renewal invoice per cycle");
  await h.prisma.invoice.update({ where: { id: renewal.id }, data: { dueAt: new Date(Date.now() - 8 * DAY) } });
  await h.prisma.subscription.update({ where: { schoolId: id }, data: { periodEnd: new Date(Date.now() - 8 * DAY) } });
  await runJobs(["dunning"]);
  const ask = await h.prisma.approval.findFirst({ where: { schoolId: id, type: "SCHOOL_SUSPEND" } });
  assert.ok(ask, "suspension waits for approval");
  h.ok(await admin.post(`/approvals/${ask.id}/decide`, { approve: true }));
  assert.equal((await school(id)).status, "SUSPENDED");
  assert.equal((await admin.post(`/schools/${id}/reactivate`, { reason: "Please open again" })).status, 409, "overdue invoices come first");
  await h.pay(finance, id, renewal.total);
  const s = await school(id);
  assert.equal(s.status, "ACTIVE");
  assert.ok(s.subscription.periodEnd > new Date());
});
test("refunds need another person and never exceed what was paid", async () => {
  const { finance, id, first } = await paying();
  const other = await h.user(["FINANCE"]);
  await h.pay(finance, id, first.total);
  assert.equal((await finance.post(`/invoices/${first.id}/credit`, { amount: first.total + 1, reason: "Too much money" })).status, 400);
  const ask = h.ok(await finance.post(`/invoices/${first.id}/credit`, { amount: 10000, refundAmount: 10000, reason: "Service problem" }));
  assert.equal((await finance.post(`/approvals/${ask.approvalId}/decide`, { approve: true })).status, 403);
  h.ok(await other.post(`/approvals/${ask.approvalId}/decide`, { approve: true }));
  const note = await h.prisma.creditNote.findFirst({ where: { invoiceId: first.id } });
  assert.equal(note.refundStatus, "PENDING");
  h.ok(await finance.post(`/credit-notes/${note.id}/refund`, { reference: "NEFT1" }));
  assert.equal((await finance.post(`/credit-notes/${note.id}/refund`, { reference: "NEFT2" })).status, 409);
  assert.equal(h.ok(await finance.get(`/ledger/${id}`)).closing, 0);
});
test("a bounced cheque reopens the invoice", async () => {
  const { finance, id, first } = await paying();
  const p = await h.pay(finance, id, first.total, { method: "CHEQUE" });
  h.ok(await finance.post(`/payments/${p}/reverse`, { reason: "Cheque bounced" }));
  const i = await inv(first.id);
  assert.equal(i.paid, 0);
  assert.equal(i.status, "ISSUED");
});
test("dashboard MRR equals the revenue report", async () => {
  const owner = await h.user(["OWNER"]);
  const [d, rep] = await Promise.all([owner.get("/dashboard"), owner.get("/reports/revenue")]);
  assert.equal(h.ok(d).revenue.find((k) => k.key === "mrr").value, h.ok(rep).kpis.find((k) => k.key === "mrr").value);
  for (const k of ["growth", "subscriptions", "usage", "support", "health"]) h.ok(await owner.get(`/reports/${k}`));
});
test("webhooks with a wrong signature are refused", async () => {
  const body = Buffer.from(JSON.stringify({ event: "payment_link.paid", payload: {} }));
  assert.equal((await h.call("POST", "/webhooks/razorpay", body, null, { "x-razorpay-signature": "00" })).status, 400);
  const good = crypto.createHmac("sha256", "test-secret").update(body).digest("hex");
  assert.equal((await h.call("POST", "/webhooks/razorpay", body, null, { "x-razorpay-signature": good })).status, 200);
});
});
