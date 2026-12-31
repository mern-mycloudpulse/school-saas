const express = require("express");
const prisma = require("../config/prisma");
const env = require("../config/env");
const razorpay = require("../services/razorpay");
const B = require("../services/billing");
const { router, sendCsv } = require("../lib/http");
const { fail, z, text, optionalText, reason, uuid, paging, sorting, contains, startOfDay, addDays, rupees } = require("../lib/util");
const { allow, fresh, schoolFor } = require("../lib/auth");
const { audit } = require("../lib/audit");
const { getSettings } = require("../lib/settings");
const { requestApproval } = require("../lib/approvals");
const { rawFile, saveFile, sendFile } = require("../lib/files");

const r = router();
const hook = express.Router();
const ofSchools = (req) => ({ school: req.schoolScope });
const money = ["subtotal", "discount", "tax", "total", "paid", "credited", "recurring", "lines", "amount"];
// Support staff see status only, never amounts.
const hide = (req, row) => (req.actor.can("billing.view") ? row : Object.fromEntries(Object.entries(row).filter(([k]) => !money.includes(k) && !["paymentLinkUrl", "allocations", "creditNotes"].includes(k))));

r.get("/invoices", allow("billing.status"), async (req, res) => {
  const { q, status, type, schoolId, from, to } = req.query;
  const where = {
    ...ofSchools(req), ...(schoolId ? { schoolId: uuid.parse(schoolId) } : {}), ...(status ? { status: { in: String(status).split(",") } } : {}), ...(type ? { type: String(type) } : {}),
    ...(q ? { OR: [{ number: contains(q) }, { school: { name: contains(q) } }, { school: { code: contains(q) } }] } : {}),
    ...(from || to ? { issuedAt: { ...(from ? { gte: startOfDay(from) } : {}), ...(to ? { lt: addDays(startOfDay(to), 1) } : {}) } } : {}),
  };
  const orderBy = sorting(req.query, ["number", "total", "dueAt", "issuedAt", "createdAt", "status"], { createdAt: "desc" });
  const include = { school: { select: { id: true, name: true, code: true } } };
  if (req.query.format === "csv") {
    if (!req.actor.can("billing.view")) fail(403, "You cannot export billing data");
    const rows = await prisma.invoice.findMany({ where, orderBy, include });
    return sendCsv(req, res, "invoices", rows.map((i) => ({ Number: i.number, School: i.school.name, Type: i.type, Status: i.status, Issued: i.issuedAt, Due: i.dueAt, "Before tax": (i.subtotal - i.discount) / 100, "Tax %": i.taxRate, Tax: i.tax / 100, Total: i.total / 100, Paid: i.paid / 100, Credited: i.credited / 100, Balance: B.balance(i) / 100 })));
  }
  const p = paging(req.query);
  const [rows, total] = await Promise.all([prisma.invoice.findMany({ where, orderBy, include, skip: p.skip, take: p.take }), prisma.invoice.count({ where })]);
  return { rows: rows.map((i) => hide(req, { ...i, balance: undefined, ...(req.actor.can("billing.view") ? { balance: B.balance(i) } : {}) })), total };
});
const findInvoice = async (req, include) => (await prisma.invoice.findFirst({ where: { id: uuid.parse(req.params.id), ...ofSchools(req) }, include: { school: true, ...include } })) ?? fail(404, "Invoice not found");
r.get("/invoices/:id", allow("billing.view"), async (req) => {
  const i = await findInvoice(req, { allocations: { include: { payment: true } }, creditNotes: true });
  const { tax, billing, branding } = await getSettings();
  const seller = { name: tax.legalName || branding.platformName, address: tax.address, taxNumber: tax.taxNumber, taxLabel: tax.taxLabel, bank: billing.bankDetails };
  const { id, name, code, status } = i.school;
  return { ...i, school: { id, name, code, status }, balance: B.balance(i), parties: i.parties ?? { seller, buyer: { name: i.school.billingName || i.school.name, address: i.school.billingAddress || i.school.address, taxNumber: i.school.taxNumber, placeOfSupply: i.school.state } }, razorpayReady: env.hasRazorpay };
});
const lineItem = z.object({ description: text(200), amount: z.coerce.number().int().min(1) });
r.post("/invoices", allow("billing.manage"), async (req) => {
  const b = z.object({ schoolId: uuid, type: z.enum(["SETUP", "MANUAL"]), lines: z.array(lineItem).min(1).max(20), discount: z.coerce.number().int().min(0).default(0), dueAt: z.coerce.date().nullish() }).parse(req.body);
  await schoolFor(req, b.schoolId);
  const i = await B.createInvoice({ ...b, lines: b.lines.map((l) => ({ ...l, recurring: false })), by: req.actor.name });
  await audit(req.actor, { action: "billing.draft", entity: "invoice", entityId: i.id, schoolId: b.schoolId, after: { total: i.total } });
  return { id: i.id };
});
r.post("/invoices/:id/issue", allow("billing.manage"), async (req) => {
  await findInvoice(req);
  await B.issueInvoice(req.params.id, req.actor);
});
r.delete("/invoices/:id", allow("billing.manage"), async (req) => {
  const i = await findInvoice(req);
  if (i.status !== "DRAFT" || i.apply) fail(409, "Only a manual draft can be removed. Use a credit note for an issued invoice.");
  await prisma.invoice.deleteMany({ where: { id: i.id, status: "DRAFT" } });
  await audit(req.actor, { action: "billing.draft_delete", entity: "invoice", entityId: i.id, schoolId: i.schoolId, before: { total: i.total } });
});
r.post("/invoices/:id/link", allow("billing.manage"), async (req) => {
  const i = await findInvoice(req);
  if (!B.OPEN.includes(i.status)) fail(409, "This invoice has nothing left to pay");
  if (!env.hasRazorpay) fail(409, "Add the Razorpay keys to .env.local first");
  return { url: (await B.ensureLink(i, i.school)).paymentLinkUrl };
});
r.post("/invoices/:id/check", allow("billing.manage"), async (req) => {
  const i = await findInvoice(req);
  if (!i.paymentLinkId) fail(409, "This invoice has no online payment link");
  return B.syncLink(i, req.actor);
});
r.post("/invoices/:id/remind", allow("billing.manage"), async (req) => {
  const i = await findInvoice(req);
  if (!B.OPEN.includes(i.status)) fail(409, "This invoice has nothing left to pay");
  const { notifySchool, later } = require("../lib/mail");
  const { billing } = await getSettings();
  later(notifySchool(i.schoolId, i.status === "OVERDUE" ? "invoice_overdue" : "invoice_issued", { number: i.number, amount: rupees(B.balance(i)), date: i.dueAt.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" }), pay: B.payText(i, billing) }));
  await audit(req.actor, { action: "billing.remind", entity: "invoice", entityId: i.id, schoolId: i.schoolId });
});
r.post("/invoices/:id/credit", allow("billing.refund"), fresh, async (req) => {
  const b = z.object({ amount: z.coerce.number().int().min(1), refundAmount: z.coerce.number().int().min(0).default(0), reason }).parse(req.body);
  const i = await findInvoice(req);
  if (["DRAFT", "CANCELLED", "WRITTEN_OFF"].includes(i.status)) fail(409, "This invoice cannot be credited");
  if (b.amount > i.total - i.credited) fail(400, `At most ${rupees(i.total - i.credited)} can be credited`);
  if (b.refundAmount > b.amount) fail(400, "The refund cannot be more than the credit");
  const { billing } = await getSettings();
  const small = b.amount <= billing.refundLimit;
  return requestApproval(req.actor, { type: "REFUND", title: `Credit ${rupees(b.amount)} on ${i.number}${b.refundAmount ? `, refund ${rupees(b.refundAmount)}` : ""}`, payload: { invoiceId: i.id, amount: b.amount, refundAmount: b.refundAmount }, reason: b.reason, permission: small ? "billing.approve" : "owner.approve", strict: true, schoolId: i.schoolId });
});
r.post("/invoices/:id/write-off", allow("billing.refund"), fresh, async (req) => {
  const b = z.object({ reason }).parse(req.body);
  const i = await findInvoice(req);
  if (!B.OPEN.includes(i.status)) fail(409, "Only an unpaid invoice can be written off");
  return requestApproval(req.actor, { type: "WRITE_OFF", title: `Write off ${rupees(B.balance(i))} on ${i.number}`, payload: { invoiceId: i.id }, reason: b.reason, permission: "owner.approve", schoolId: i.schoolId });
});

// Payments.
r.get("/payments", allow("billing.status"), async (req, res) => {
  const { q, status, method, schoolId } = req.query;
  const where = { ...ofSchools(req), ...(schoolId ? { schoolId: uuid.parse(schoolId) } : {}), ...(status ? { status: String(status) } : {}), ...(method ? { method: String(method) } : {}), ...(q ? { OR: [{ reference: contains(q) }, { school: { name: contains(q) } }] } : {}) };
  const orderBy = sorting(req.query, ["receivedAt", "amount", "status", "createdAt"], { createdAt: "desc" });
  const include = { school: { select: { id: true, name: true, code: true } }, allocations: { include: { invoice: { select: { number: true } } } } };
  if (req.query.format === "csv") {
    if (!req.actor.can("billing.view")) fail(403, "You cannot export billing data");
    return sendCsv(req, res, "payments", (await prisma.payment.findMany({ where, orderBy, include })).map((x) => ({ Received: x.receivedAt, School: x.school.name, Method: x.method, Reference: x.reference, Status: x.status, Amount: x.amount / 100 })));
  }
  const p = paging(req.query);
  const [rows, total] = await Promise.all([prisma.payment.findMany({ where, orderBy, include, skip: p.skip, take: p.take }), prisma.payment.count({ where })]);
  return { rows: rows.map((x) => hide(req, { ...x, proofFile: undefined, hasProof: Boolean(x.proofFile) })), total };
});
r.post("/payments", allow("billing.manage"), async (req) => {
  const b = z.object({ schoolId: uuid, invoiceId: uuid.nullish(), amount: z.coerce.number().int().min(100, "Enter an amount"), method: z.enum(["BANK", "CHEQUE", "CASH"]), reference: text(80), receivedAt: z.coerce.date(), note: optionalText(300) }).parse(req.body);
  await schoolFor(req, b.schoolId);
  if (b.receivedAt > new Date()) fail(400, "The date cannot be in the future");
  if (b.invoiceId && !(await prisma.invoice.count({ where: { id: b.invoiceId, schoolId: b.schoolId } }))) fail(400, "That invoice belongs to another school");
  if (await prisma.payment.count({ where: { reference: b.reference } })) fail(409, "A payment with this reference is already recorded");
  const x = await prisma.payment.create({ data: { ...b, recordedBy: req.actor.name } });
  await audit(req.actor, { action: "billing.payment.record", entity: "payment", entityId: x.id, schoolId: b.schoolId, after: b });
  return { id: x.id };
});
const findPayment = async (req) => (await prisma.payment.findFirst({ where: { id: uuid.parse(req.params.id), ...ofSchools(req) } })) ?? fail(404, "Payment not found");
r.post("/payments/:id/proof", allow("billing.manage"), rawFile, async (req) => {
  const x = await findPayment(req);
  if (x.status !== "PENDING") fail(409, "This payment was already checked");
  const f = await saveFile(req);
  await prisma.payment.update({ where: { id: x.id }, data: { proofFile: f.storedName } });
});
r.get("/payments/:id/proof", allow("billing.view"), async (req, res) => {
  const x = await findPayment(req);
  await sendFile(res, x.proofFile, `proof-${x.reference}`);
});
r.post("/payments/:id/verify", allow("billing.manage", "billing.override"), async (req) => {
  const b = z.object({ approve: z.boolean(), reason: optionalText(300) }).parse(req.body);
  const x = await findPayment(req);
  if (b.approve) {
    // Admins do not check bank records, so accepting one is an exception that needs a reason.
    if (!req.actor.can("billing.manage") && !b.reason) fail(400, "Give a reason for accepting this before Finance checks it");
    await B.verifyPayment(x.id, req.actor, b.reason);
  } else {
    if (!b.reason) fail(400, "Give a reason for rejecting");
    const done = await prisma.payment.updateMany({ where: { id: x.id, status: "PENDING" }, data: { status: "REJECTED", rejectionReason: b.reason } });
    if (!done.count) fail(409, "This payment was already checked");
    await audit(req.actor, { action: "billing.payment.reject", entity: "payment", entityId: x.id, schoolId: x.schoolId, reason: b.reason });
  }
});
r.post("/payments/:id/reverse", allow("billing.manage"), fresh, async (req) => {
  const b = z.object({ reason }).parse(req.body);
  await findPayment(req);
  await B.reversePayment(req.params.id, req.actor, b.reason);
});

// Credit notes and refunds.
r.get("/credit-notes", allow("billing.view"), async (req, res) => {
  const where = { invoice: ofSchools(req), ...(req.query.refund ? { refundStatus: String(req.query.refund) } : {}), ...(req.query.q ? { OR: [{ number: contains(req.query.q) }, { invoice: { number: contains(req.query.q) } }] } : {}) };
  const include = { invoice: { select: { number: true, school: { select: { id: true, name: true } } } } };
  if (req.query.format === "csv") return sendCsv(req, res, "credit-notes", (await prisma.creditNote.findMany({ where, include, orderBy: { createdAt: "desc" } })).map((c) => ({ Number: c.number, Date: c.createdAt, School: c.invoice.school.name, Invoice: c.invoice.number, Amount: c.amount / 100, "Tax part": c.tax / 100, Refund: c.refundAmount / 100, "Refund status": c.refundStatus, Reason: c.reason })));
  const p = paging(req.query);
  const [rows, total] = await Promise.all([prisma.creditNote.findMany({ where, include, orderBy: { createdAt: "desc" }, skip: p.skip, take: p.take }), prisma.creditNote.count({ where })]);
  return { rows, total };
});
r.post("/credit-notes/:id/refund", allow("billing.manage"), fresh, async (req) => {
  const b = z.object({ reference: optionalText(80) }).parse(req.body);
  const c = await prisma.creditNote.findUnique({ where: { id: uuid.parse(req.params.id) } });
  if (!c || !["PENDING", "FAILED"].includes(c.refundStatus)) fail(409, "There is no refund waiting on this credit note");
  if (!b.reference) {
    const out = await B.sendRefund(c.id);
    if (out.refundStatus !== "DONE") fail(409, "This was not paid through Razorpay. Send the money by bank and enter the reference.");
  } else {
    const done = await prisma.creditNote.updateMany({ where: { id: c.id, refundStatus: { in: ["PENDING", "FAILED"] } }, data: { refundStatus: "DONE", refundRef: b.reference, refundedAt: new Date() } });
    if (!done.count) fail(409, "This refund was already sent");
  }
  await audit(req.actor, { action: "billing.refund.sent", entity: "credit_note", entityId: c.id, schoolId: c.schoolId, after: { reference: b.reference ?? "Razorpay", amount: c.refundAmount } });
});

// Ledger and statement of one school.
r.get("/ledger/:schoolId", allow("billing.view"), async (req, res) => {
  const s = await schoolFor(req, uuid.parse(req.params.schoolId));
  const from = req.query.from ? startOfDay(req.query.from) : new Date(0);
  const to = req.query.to ? addDays(startOfDay(req.query.to), 1) : addDays(new Date(), 1);
  const [before, entries] = await Promise.all([
    prisma.ledgerEntry.aggregate({ where: { schoolId: s.id, at: { lt: from } }, _sum: { debit: true, credit: true } }),
    prisma.ledgerEntry.findMany({ where: { schoolId: s.id, at: { gte: from, lt: to } }, orderBy: [{ at: "asc" }, { id: "asc" }] }),
  ]);
  const opening = (before._sum.debit ?? 0) - (before._sum.credit ?? 0);
  let running = opening;
  const rows = entries.map((e) => ({ ...e, id: String(e.id), balance: (running += e.debit - e.credit) }));
  if (req.query.format === "csv") return sendCsv(req, res, `statement-${s.code}`, rows.map((e) => ({ Date: e.at, Type: e.type, Reference: e.reference, Description: e.description, Charged: e.debit / 100, Received: e.credit / 100, Balance: e.balance / 100 })));
  return { school: { id: s.id, name: s.name, code: s.code }, opening, rows, closing: running, credit: s.creditBalance };
});

// Reconciliation: compares money the gateway or bank saw with what is recorded here.
async function match(source, item) {
  const payment = await prisma.payment.findUnique({ where: { reference: item.reference } });
  const ok = payment?.status === "VERIFIED";
  const status = !ok ? "UNMATCHED" : payment.amount === item.amount ? "MATCHED" : "MISMATCH";
  if (status === "MATCHED") await prisma.payment.update({ where: { id: payment.id }, data: { reconciledAt: new Date() } });
  const old = await prisma.reconciliationItem.findUnique({ where: { source_reference: { source, reference: item.reference } } });
  if (old?.status === "RESOLVED") return "RESOLVED";
  const data = { amount: item.amount, settledAt: item.settledAt, status, paymentId: payment?.id ?? null };
  await prisma.reconciliationItem.upsert({ where: { source_reference: { source, reference: item.reference } }, create: { source, reference: item.reference, ...data }, update: data });
  return status;
}
const tally = (list) => list.reduce((o, s) => ({ ...o, [s]: (o[s] ?? 0) + 1 }), {});
r.get("/reconciliation", allow("billing.view"), async (req) => {
  const p = paging(req.query);
  const where = req.query.status ? { status: String(req.query.status) } : {};
  const { billing } = await getSettings();
  const [rows, total, groups, missing] = await Promise.all([
    prisma.reconciliationItem.findMany({ where, orderBy: { settledAt: "desc" }, skip: p.skip, take: p.take }), prisma.reconciliationItem.count({ where }),
    prisma.reconciliationItem.groupBy({ by: ["status"], _count: true }),
    prisma.payment.count({ where: { status: "VERIFIED", method: { not: "CASH" }, reconciledAt: null, receivedAt: { lt: addDays(new Date(), -billing.reconcileDays) } } }),
  ]);
  return { rows: rows.map((x) => ({ ...x, late: ["MISMATCH", "UNMATCHED"].includes(x.status) && x.createdAt < addDays(new Date(), -billing.reconcileDays) })), total, counts: Object.fromEntries(groups.map((g) => [g.status, g._count])), missing, razorpayReady: env.hasRazorpay };
});
r.post("/reconciliation/razorpay", allow("billing.manage"), async (req) => {
  const { days } = z.object({ days: z.coerce.number().int().min(1).max(90).default(30) }).parse(req.body ?? {});
  const results = [];
  for (let skip = 0; skip < 1000; skip += 100) {
    const { items } = await razorpay.listPayments(addDays(new Date(), -days).getTime(), Date.now(), skip);
    for (const x of items.filter((i) => i.status === "captured")) results.push(await match("RAZORPAY", { reference: x.id, amount: x.amount, settledAt: new Date(x.created_at * 1000) }));
    if (items.length < 100) break;
  }
  await audit(req.actor, { action: "billing.reconcile", entity: "reconciliation", after: { source: "Razorpay", ...tally(results) } });
  return { checked: results.length, ...tally(results) };
});
r.post("/reconciliation/bank", allow("billing.manage"), async (req) => {
  const { rows } = z.object({ rows: z.array(z.object({ reference: text(80), amount: z.coerce.number().int().min(1), settledAt: z.coerce.date() })).min(1).max(500) }).parse(req.body);
  const results = [];
  for (const x of rows) results.push(await match("BANK", x));
  await audit(req.actor, { action: "billing.reconcile", entity: "reconciliation", after: { source: "Bank", ...tally(results) } });
  return { checked: results.length, ...tally(results) };
});
r.post("/reconciliation/:id/resolve", allow("billing.manage"), async (req) => {
  const b = z.object({ note: reason }).parse(req.body);
  await prisma.reconciliationItem.update({ where: { id: uuid.parse(req.params.id) }, data: { status: "RESOLVED", note: b.note, resolvedBy: req.actor.name, resolvedAt: new Date() } });
  await audit(req.actor, { action: "billing.reconcile.resolve", entity: "reconciliation", entityId: req.params.id, reason: b.note });
});

// Razorpay calls this address. The signature is checked against the raw body, then the link is read back from Razorpay.
hook.post("/razorpay", express.raw({ type: () => true, limit: "1mb" }), async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !razorpay.validWebhook(req.body, req.headers["x-razorpay-signature"])) return res.status(400).json({ status: "error", message: "Invalid signature" });
  const event = JSON.parse(req.body.toString("utf8"));
  const linkId = event.payload?.payment_link?.entity?.id;
  if (event.event === "payment_link.paid" && linkId) {
    const invoice = await prisma.invoice.findUnique({ where: { paymentLinkId: linkId } });
    if (invoice) await B.syncLink(invoice, null);
  }
  return res.json({ ok: true });
});

module.exports = { routes: r, hook };
