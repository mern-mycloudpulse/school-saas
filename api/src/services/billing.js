const prisma = require("../config/prisma");
const env = require("../config/env");
const razorpay = require("./razorpay");
const { changeStatus, completeStep } = require("./schools");
const { schoolAccess, LIMITS } = require("./modules");
const { audit } = require("../lib/audit");
const { getSettings } = require("../lib/settings");
const { TRIAL_PLAN } = require("../data/defaults");
const { onApproved } = require("../lib/approvals");
const { notifySchool, later } = require("../lib/mail");
const { fail, addDays, addMonths, financialYear, rupees, showDate, DAY } = require("../lib/util");

const MONTHS = { MONTHLY: 1, QUARTERLY: 3, ANNUAL: 12 };
const PRICE_FIELD = { MONTHLY: "monthly", QUARTERLY: "quarterly", ANNUAL: "annual" };
const PAYING = ["ACTIVE", "DUE", "GRACE"];
const OPEN = ["ISSUED", "PARTIAL", "OVERDUE"];
const planPrice = (version, cycle) => version[PRICE_FIELD[cycle]];
const balance = (inv) => Math.max(0, inv.total - inv.paid - inv.credited);
const subInclude = { planVersion: { include: { plan: true } }, addOns: { include: { addOn: true } } };

function activeDiscount(sub, at = new Date()) {
  return sub.discountPercent && (!sub.discountUntil || sub.discountUntil > at) ? sub.discountPercent : 0;
}
/** Monthly recurring revenue of one subscription, without tax or one-time fees. */
function mrrOf(sub) {
  if (!sub || !PAYING.includes(sub.status)) return 0;
  const plan = planPrice(sub.planVersion, sub.cycle) / MONTHS[sub.cycle];
  const addOns = sub.addOns.filter((a) => a.status === "ACTIVE").reduce((n, a) => n + a.addOn.monthly * a.quantity, 0);
  return Math.round((plan + addOns) * (1 - activeDiscount(sub) / 100));
}
const loadSub = (schoolId, db = prisma) => db.subscription.findUnique({ where: { schoolId }, include: subInclude });

/** Newest version that has taken effect. Older versions stay attached to running cycles. */
async function currentVersion(planId, at = new Date()) {
  const v = await prisma.planVersion.findFirst({ where: { planId, effectiveFrom: { lte: at } }, orderBy: { version: "desc" }, include: { plan: true } });
  return v ?? fail(404, "Plan not found");
}

/** A plan that can be sold. The free trial cannot. */
async function paidVersion(planId, at) {
  const v = await currentVersion(planId, at);
  if (v.plan.key === TRIAL_PLAN) fail(409, "The free trial plan cannot be sold. Choose a paid plan.");
  return v;
}

async function subEvent(schoolId, type, detail, before, after, actor, reason) {
  await prisma.subscriptionEvent.create({ data: { schoolId, type, detail, mrrBefore: before, mrrAfter: after, by: actor?.name ?? "System", reason } });
}

async function nextNumber(prefix, db) {
  const { general } = await getSettings();
  const series = `${prefix}/${financialYear(new Date(), general.financialYearStart)}`;
  const { last } = await db.numberSeries.upsert({ where: { key: series }, create: { key: series, last: 1 }, update: { last: { increment: 1 } } });
  return `${series}/${String(last).padStart(4, "0")}`;
}

function taxRateOn(tax, date = new Date()) {
  const active = tax.rates.filter((r) => new Date(r.from) <= date).sort((a, b) => new Date(b.from) - new Date(a.from));
  return active[0]?.rate ?? 0;
}

/** Creates a draft invoice. Lines: { description, amount, recurring }. */
async function createInvoice({ schoolId, type, lines, discount = 0, apply = null, periodStart, periodEnd, dueAt, couponCode, by }) {
  const { tax } = await getSettings();
  const subtotal = lines.reduce((n, l) => n + l.amount, 0);
  if (discount > subtotal) discount = subtotal;
  const rate = taxRateOn(tax);
  const taxable = subtotal - discount;
  const taxAmount = Math.round((taxable * rate) / 100);
  return prisma.invoice.create({
    data: {
      schoolId, type, lines, subtotal, discount, taxRate: rate, tax: taxAmount, total: taxable + taxAmount,
      recurring: lines.filter((l) => l.recurring).reduce((n, l) => n + l.amount, 0),
      periodStart, periodEnd, dueAt, apply, couponCode, createdBy: by,
    },
  });
}

/** Locks the invoice, numbers it, uses any credit, adds a payment link and emails the school. */
async function issueInvoice(id, actor) {
  const { tax, billing, branding } = await getSettings();
  const school = (await prisma.invoice.findUniqueOrThrow({ where: { id }, include: { school: true } })).school;
  let invoice = await prisma.$transaction(async (db) => {
    const claimed = await db.invoice.updateMany({ where: { id, status: "DRAFT" }, data: { status: "ISSUED", issuedAt: new Date() } });
    if (!claimed.count) fail(409, "This invoice was already issued");
    const draft = await db.invoice.findUnique({ where: { id } });
    const number = await nextNumber(billing.invoicePrefix, db);
    const fresh = await db.school.findUnique({ where: { id: school.id } });
    const credit = Math.min(fresh.creditBalance, draft.total);
    if (credit) await db.school.update({ where: { id: school.id }, data: { creditBalance: { decrement: credit } } });
    await db.ledgerEntry.create({ data: { schoolId: school.id, type: "INVOICE", reference: number, description: `${draft.type.toLowerCase()} invoice`, debit: draft.total } });
    await audit(actor, { action: "billing.issue", entity: "invoice", entityId: id, schoolId: school.id, after: { number, total: draft.total, creditUsed: credit } }, db);
    return db.invoice.update({
      where: { id },
      data: {
        number, paid: credit, status: credit >= draft.total ? "PAID" : credit ? "PARTIAL" : "ISSUED", paidAt: credit >= draft.total ? new Date() : null,
        dueAt: draft.dueAt ?? addDays(new Date(), billing.paymentTermDays),
        parties: {
          seller: { name: tax.legalName || branding.platformName, address: tax.address, taxNumber: tax.taxNumber, taxLabel: tax.taxLabel, bank: billing.bankDetails },
          buyer: { name: school.billingName || school.name, address: school.billingAddress || `${school.address}, ${school.city}, ${school.state}`, taxNumber: school.taxNumber, placeOfSupply: school.state },
        },
      },
    });
  });
  if (invoice.status === "PAID") await onPaid(invoice, actor);
  else {
    invoice = await ensureLink(invoice, school).catch((e) => (console.error("Payment link:", e.message), invoice));
    later(notifySchool(school.id, "invoice_issued", { number: invoice.number, amount: rupees(balance(invoice)), date: showDate(invoice.dueAt), pay: payText(invoice, billing) }));
  }
  return invoice;
}

const payText = (invoice, billing) => (invoice.paymentLinkUrl ? `Pay online: ${invoice.paymentLinkUrl}` : billing.bankDetails ? `Pay by bank transfer:\n${billing.bankDetails}` : "Reply to this email for payment details.");

async function ensureLink(invoice, school) {
  if (invoice.paymentLinkUrl || !env.hasRazorpay || !OPEN.includes(invoice.status)) return invoice;
  const link = await razorpay.createLink({ amount: balance(invoice), reference: invoice.id, description: `Invoice ${invoice.number}`, name: school.name, email: school.email, phone: school.phone });
  return prisma.invoice.update({ where: { id: invoice.id }, data: { paymentLinkId: link.id, paymentLinkUrl: link.short_url } });
}

// The amount due changed, so the old link must stop working before a new one is made.
async function refreshLink(invoiceId) {
  const invoice = await prisma.invoice.findUnique({ where: { id: invoiceId }, include: { school: true } });
  if (!invoice.paymentLinkId) return;
  await razorpay.cancelLink(invoice.paymentLinkId).catch(() => {});
  const cleared = await prisma.invoice.update({ where: { id: invoiceId }, data: { paymentLinkId: null, paymentLinkUrl: null } });
  await ensureLink(cleared, invoice.school).catch((e) => console.error("Payment link:", e.message));
}

const statusOf = (inv) => {
  if (inv.credited >= inv.total) return "CANCELLED";
  if (balance(inv) === 0) return "PAID";
  if (inv.dueAt && inv.dueAt < new Date()) return "OVERDUE";
  return inv.paid ? "PARTIAL" : "ISSUED";
};

/** Accepts a payment: named invoice first, then the oldest unpaid ones. Extra money becomes credit. */
async function verifyPayment(paymentId, actor, note) {
  const { paid, payment, touched } = await prisma.$transaction(async (db) => {
    const claimed = await db.payment.updateMany({ where: { id: paymentId, status: "PENDING" }, data: { status: "VERIFIED", verifiedBy: actor?.name ?? "Razorpay", verifiedAt: new Date() } });
    if (!claimed.count) fail(409, "This payment was already checked");
    const payment = await db.payment.findUnique({ where: { id: paymentId } });
    // Locks the school row, so two payments cannot settle the same invoice at once.
    await db.school.update({ where: { id: payment.schoolId }, data: { creditBalance: { increment: 0 } } });
    const open = await db.invoice.findMany({ where: { schoolId: payment.schoolId, status: { in: OPEN } }, orderBy: [{ dueAt: "asc" }, { createdAt: "asc" }] });
    open.sort((a, b) => (b.id === payment.invoiceId) - (a.id === payment.invoiceId));
    let left = payment.amount;
    const paid = [];
    const touched = [];
    for (const inv of open) {
      const amount = Math.min(left, balance(inv));
      if (!amount) continue;
      left -= amount;
      const next = { ...inv, paid: inv.paid + amount };
      const status = statusOf(next);
      await db.paymentAllocation.create({ data: { paymentId, invoiceId: inv.id, amount } });
      const saved = await db.invoice.update({ where: { id: inv.id }, data: { paid: next.paid, status, paidAt: status === "PAID" ? new Date() : null } });
      (status === "PAID" ? paid : touched).push(saved);
    }
    if (left) await db.school.update({ where: { id: payment.schoolId }, data: { creditBalance: { increment: left } } });
    await db.ledgerEntry.create({ data: { schoolId: payment.schoolId, type: "PAYMENT", reference: payment.reference, description: `${payment.method.toLowerCase()} payment${left ? ` (${rupees(left)} kept as credit)` : ""}`, credit: payment.amount, at: payment.receivedAt } });
    await audit(actor, { action: "billing.payment.verify", entity: "payment", entityId: paymentId, schoolId: payment.schoolId, after: { amount: payment.amount, method: payment.method, reference: payment.reference, credit: left }, reason: note }, db);
    return { paid, payment, touched };
  });
  for (const inv of paid) await onPaid(inv, actor);
  for (const inv of touched) later(refreshLink(inv.id));
  await settleStatus(payment.schoolId, actor);
  later(notifySchool(payment.schoolId, "payment_received", { amount: rupees(payment.amount), reference: payment.reference }));
  return payment;
}

/** Runs what the invoice was for, exactly once. */
async function onPaid(invoice, actor) {
  if (!invoice.apply) return;
  const claimed = await prisma.invoice.updateMany({ where: { id: invoice.id, appliedAt: null }, data: { appliedAt: new Date() } });
  if (!claimed.count) return;
  const { schoolId, apply } = invoice;
  const sub = await loadSub(schoolId);
  const before = mrrOf(sub);
  const now = new Date();
  if (apply.kind === "START") {
    const wasTrial = sub.trialUsed;
    const start = apply.startAt ? new Date(apply.startAt) : now;
    const periodEnd = addMonths(start, MONTHS[apply.cycle]);
    await prisma.subscription.update({ where: { schoolId }, data: { planVersionId: apply.planVersionId, cycle: apply.cycle, status: "ACTIVE", startedAt: sub.startedAt ?? start, periodStart: start, periodEnd } });
    await prisma.subscriptionAddOn.updateMany({ where: { subscriptionId: sub.id, status: "PENDING" }, data: { status: "ACTIVE", startedAt: now, endsAt: periodEnd } });
    const after = await loadSub(schoolId);
    await subEvent(schoolId, wasTrial ? "CONVERTED" : "STARTED", `${after.planVersion.plan.name}, ${apply.cycle.toLowerCase()}`, before, mrrOf(after), actor);
    await changeStatus(schoolId, "ACTIVE", { actor, reason: `Invoice ${invoice.number} paid` });
    await completeStep(schoolId, "plan", actor);
  } else if (apply.kind === "RENEW") {
    // A school that comes back after its period ended starts a new period from today.
    const late = !["ACTIVE", "DUE", "GRACE"].includes(sub.status);
    const start = late ? now : sub.periodEnd;
    const periodEnd = addMonths(start, MONTHS[sub.nextCycle ?? sub.cycle]);
    await prisma.subscription.update({ where: { schoolId }, data: { status: "ACTIVE", periodStart: start, periodEnd, cancelAt: null, ...(apply.planVersionId && !sub.nextPlanId ? { planVersionId: apply.planVersionId } : {}) } });
    await prisma.subscriptionAddOn.updateMany({ where: { subscriptionId: sub.id, status: "ACTIVE" }, data: { endsAt: periodEnd } });
    const after = await loadSub(schoolId);
    await subEvent(schoolId, "RENEWED", `Until ${showDate(periodEnd)}`, before, mrrOf(after), actor);
  } else if (apply.kind === "UPGRADE") {
    const from = sub.planVersion.plan.name;
    await prisma.subscription.update({ where: { schoolId }, data: { planVersionId: apply.planVersionId, nextPlanId: null, nextCycle: null, nextAt: null } });
    const after = await loadSub(schoolId);
    await subEvent(schoolId, "UPGRADED", `${from} to ${after.planVersion.plan.name}`, before, mrrOf(after), actor);
  } else if (apply.kind === "ADDON") {
    await prisma.subscriptionAddOn.update({ where: { id: apply.itemId }, data: { status: "ACTIVE", startedAt: now, endsAt: sub.periodEnd } });
    const after = await loadSub(schoolId);
    const item = after.addOns.find((a) => a.id === apply.itemId);
    await subEvent(schoolId, "ADDON", item.addOn.name, before, mrrOf(after), actor);
  }
  await audit(actor, { action: "subscriptions.apply", entity: "subscription", entityId: sub.id, schoolId, after: { invoice: invoice.number, ...apply } });
}

/** Brings a school out of grace or suspension once nothing is overdue. */
async function settleStatus(schoolId, actor) {
  const school = await prisma.school.findUnique({ where: { id: schoolId } });
  const unpaid = school.statusReason?.startsWith("Non-payment");
  if (school.status !== "GRACE" && !(school.status === "SUSPENDED" && unpaid)) return;
  if (await prisma.invoice.count({ where: { schoolId, status: { in: OPEN }, dueAt: { lt: new Date() } } })) return;
  await prisma.subscription.updateMany({ where: { schoolId, status: { in: ["GRACE", "EXPIRED"] }, periodEnd: { gt: new Date() } }, data: { status: "ACTIVE" } });
  if (await prisma.subscription.count({ where: { schoolId, status: "ACTIVE" } })) await changeStatus(schoolId, "ACTIVE", { actor, reason: "Payment received" });
}

/** Undoes a verified payment, for example a bounced cheque. */
async function reversePayment(paymentId, actor, reason) {
  const payment = await prisma.$transaction(async (db) => {
    const claimed = await db.payment.updateMany({ where: { id: paymentId, status: "VERIFIED", method: { not: "RAZORPAY" } }, data: { status: "REVERSED", rejectionReason: reason } });
    if (!claimed.count) fail(409, "Only a verified offline payment can be reversed");
    const p = await db.payment.findUnique({ where: { id: paymentId }, include: { allocations: { include: { invoice: true } } } });
    for (const a of p.allocations) {
      const next = { ...a.invoice, paid: a.invoice.paid - a.amount };
      await db.invoice.update({ where: { id: a.invoiceId }, data: { paid: next.paid, status: statusOf(next), paidAt: null } });
    }
    const extra = p.amount - p.allocations.reduce((n, a) => n + a.amount, 0);
    if (extra) await db.school.update({ where: { id: p.schoolId }, data: { creditBalance: { decrement: extra } } });
    await db.ledgerEntry.create({ data: { schoolId: p.schoolId, type: "REVERSAL", reference: p.reference, description: reason, debit: p.amount } });
    await audit(actor, { action: "billing.payment.reverse", entity: "payment", entityId: paymentId, schoolId: p.schoolId, before: { status: "VERIFIED" }, after: { status: "REVERSED" }, reason }, db);
    return p;
  });
  later(notifySchool(payment.schoolId, "school_status", { title: "Payment reversed", message: `Your payment of ${rupees(payment.amount)} (${payment.reference}) was reversed.\n\nReason: ${reason}` }));
}

/** Checks a payment link with Razorpay itself, so nobody can fake a success message. */
async function syncLink(invoice, actor) {
  if (!invoice.paymentLinkId) return { paid: false };
  const link = await razorpay.getLink(invoice.paymentLinkId);
  if (link.status !== "paid") return { paid: false, status: link.status };
  const p = (link.payments ?? []).find((x) => x.status === "captured") ?? link.payments?.[0];
  if (!p) return { paid: false, status: link.status };
  await recordOnline({ schoolId: invoice.schoolId, invoiceId: invoice.id, amount: link.amount_paid, reference: p.payment_id, at: new Date((p.created_at ?? Date.now() / 1000) * 1000) }, actor);
  return { paid: true };
}
async function recordOnline({ schoolId, invoiceId, amount, reference, at }, actor) {
  let payment = await prisma.payment.findUnique({ where: { reference } });
  if (payment?.status === "VERIFIED") return payment;
  payment ??= await prisma.payment.create({ data: { schoolId, invoiceId, amount, method: "RAZORPAY", reference, receivedAt: at, recordedBy: "Razorpay" } });
  return verifyPayment(payment.id, actor);
}

// ── Credit notes, refunds and write-offs ──

onApproved("REFUND", async ({ payload, actor, approver, reason }) => {
  const { billing } = await getSettings();
  const note = await prisma.$transaction(async (db) => {
    // Locks the invoice, so two credits cannot pass the limit together.
    await db.invoice.update({ where: { id: payload.invoiceId }, data: { credited: { increment: 0 } } });
    const inv = await db.invoice.findUnique({ where: { id: payload.invoiceId } });
    if (["DRAFT", "CANCELLED", "WRITTEN_OFF"].includes(inv.status)) fail(409, "This invoice cannot be credited");
    if (payload.amount > inv.total - inv.credited) fail(409, "The amount is more than what is left on the invoice");
    const next = { ...inv, credited: inv.credited + payload.amount };
    const excess = Math.max(0, inv.paid + next.credited - inv.total);
    if (payload.refundAmount > excess) fail(409, `At most ${rupees(excess)} can be refunded`);
    const number = await nextNumber(billing.creditPrefix, db);
    const kept = excess - payload.refundAmount - Math.max(0, inv.paid + inv.credited - inv.total);
    await db.invoice.update({ where: { id: inv.id }, data: { credited: next.credited, status: statusOf(next) } });
    if (kept > 0) await db.school.update({ where: { id: inv.schoolId }, data: { creditBalance: { increment: kept } } });
    await db.ledgerEntry.create({ data: { schoolId: inv.schoolId, type: "CREDIT_NOTE", reference: number, description: `Against ${inv.number}`, credit: payload.amount } });
    if (payload.refundAmount) await db.ledgerEntry.create({ data: { schoolId: inv.schoolId, type: "REFUND", reference: number, description: `Refund for ${inv.number}`, debit: payload.refundAmount } });
    const row = await db.creditNote.create({
      data: { number, invoiceId: inv.id, schoolId: inv.schoolId, amount: payload.amount, tax: Math.round((payload.amount * inv.tax) / (inv.total || 1)), refundAmount: payload.refundAmount, refundStatus: payload.refundAmount ? "PENDING" : "NONE", reason, requestedBy: actor.name, approvedBy: approver.name },
    });
    await audit(approver, { action: "billing.credit_note", entity: "invoice", entityId: inv.id, schoolId: inv.schoolId, after: { number, amount: payload.amount, refund: payload.refundAmount }, reason }, db);
    return { ...row, invoiceNumber: inv.number };
  });
  if (note.refundAmount) await sendRefund(note.id).catch((e) => console.error("Refund:", e.message));
  later(refreshLink(note.invoiceId));
  later(notifySchool(note.schoolId, "credit_note", { number: note.number, amount: rupees(note.amount), invoice: note.invoiceNumber, reason }));
  return note;
});

/** Refunds through Razorpay when the invoice was paid online. Otherwise Finance enters the bank reference. */
async function sendRefund(creditNoteId) {
  const note = await prisma.creditNote.findUnique({ where: { id: creditNoteId }, include: { invoice: { include: { allocations: { include: { payment: true } } } } } });
  const online = note.invoice.allocations.find((a) => a.payment.method === "RAZORPAY" && a.payment.status === "VERIFIED" && a.payment.amount >= note.refundAmount);
  if (!online) return note;
  const claimed = await prisma.creditNote.updateMany({ where: { id: note.id, refundStatus: { in: ["PENDING", "FAILED"] }, refundRef: null }, data: { refundRef: `sending-${note.id}` } });
  if (!claimed.count) return note;
  try {
    const r = await razorpay.refund(online.payment.reference, note.refundAmount, note.reason);
    return await prisma.creditNote.update({ where: { id: note.id }, data: { refundStatus: "DONE", refundRef: r.id, refundedAt: new Date() } });
  } catch (error) {
    await prisma.creditNote.update({ where: { id: note.id }, data: { refundStatus: "FAILED", refundRef: null } });
    throw error;
  }
}

onApproved("WRITE_OFF", async ({ payload, approver, reason }) => {
  const inv = await prisma.invoice.findUnique({ where: { id: payload.invoiceId } });
  if (!OPEN.includes(inv.status)) fail(409, "Only an unpaid invoice can be written off");
  const claimed = await prisma.invoice.updateMany({ where: { id: inv.id, status: inv.status }, data: { status: "WRITTEN_OFF" } });
  if (!claimed.count) fail(409, "The invoice changed. Please try again.");
  await prisma.$transaction([
    prisma.school.update({ where: { id: inv.schoolId }, data: { flagged: true } }),
    prisma.ledgerEntry.create({ data: { schoolId: inv.schoolId, type: "WRITE_OFF", reference: inv.number, description: reason, credit: balance(inv) } }),
    audit(approver, { action: "billing.write_off", entity: "invoice", entityId: inv.id, schoolId: inv.schoolId, before: { status: inv.status }, after: { status: "WRITTEN_OFF", amount: balance(inv) }, reason }),
  ]);
});

// ── Subscriptions ──

async function startTrial(school, planId, actor, reason) {
  const { subscriptions } = await getSettings();
  const existing = await prisma.subscription.findUnique({ where: { schoolId: school.id } });
  if (existing?.trialUsed) fail(409, "This school already used its trial");
  if (existing && existing.status !== "PENDING") fail(409, "This school already has a subscription");
  // Without a chosen plan, the school gets the free trial plan.
  const id = planId ?? (await prisma.plan.findUnique({ where: { key: TRIAL_PLAN } }))?.id ?? fail(404, "The free trial plan is missing. Run npm run db:seed.");
  if (!school.verifiedAt && !school.goLiveException) fail(409, "Verify the school first, or ask the Owner for an exception");
  const version = await currentVersion(id);
  if (version.plan.status !== "PUBLISHED") fail(409, "Publish the plan first");
  const trialEndsAt = addDays(new Date(), subscriptions.trialDays);
  const data = { planVersionId: version.id, status: "TRIAL", trialUsed: true, trialEndsAt };
  const sub = await prisma.subscription.upsert({ where: { schoolId: school.id }, create: { schoolId: school.id, ...data }, update: data });
  await subEvent(school.id, "TRIAL_STARTED", version.plan.name, 0, 0, actor, reason);
  await audit(actor, { action: "subscriptions.trial", entity: "subscription", entityId: sub.id, schoolId: school.id, after: { plan: version.plan.name, trialEndsAt }, reason });
  await changeStatus(school.id, "TRIAL", { actor, reason: reason || "Trial started" });
  await completeStep(school.id, "plan", actor);
  return sub;
}

async function couponDiscount(code, schoolId, amount) {
  const c = await prisma.coupon.findUnique({ where: { code: code.toUpperCase() }, include: { _count: { select: { uses: true } } } });
  const now = new Date();
  if (!c || !c.active || c.validFrom > now || c.validUntil < now) fail(409, "This coupon is not valid");
  if (c._count.uses >= c.maxUses) fail(409, "This coupon has been fully used");
  if (await prisma.couponRedemption.count({ where: { couponId: c.id, schoolId } })) fail(409, "This school already used this coupon");
  return { coupon: c, discount: c.kind === "PERCENT" ? Math.round((amount * c.value) / 100) : Math.min(c.value, amount) };
}

/** Assigns a paid plan and issues the first invoice. The plan starts when it is paid. */
async function assignPlan(school, { planId, cycle, addOnIds = [], couponCode, discountPercent = 0, startAt }, actor, reason) {
  const existing = await loadSub(school.id);
  if (existing && PAYING.includes(existing.status)) fail(409, "This school already has an active plan. Use upgrade or downgrade.");
  if (!school.verifiedAt && !school.goLiveException) fail(409, "Verify the school first, or ask the Owner for an exception");
  if (await prisma.invoice.count({ where: { schoolId: school.id, type: "SUBSCRIPTION", status: { in: OPEN } } })) fail(409, "There is already an unpaid subscription invoice for this school");
  const version = await paidVersion(planId);
  if (version.plan.status !== "PUBLISHED") fail(409, "Publish the plan first");
  if (version.plan.isCustom && version.plan.schoolId !== school.id) fail(409, "This custom plan belongs to another school");
  const addOns = await prisma.addOn.findMany({ where: { id: { in: addOnIds }, active: true } });
  const months = MONTHS[cycle];
  const lines = [{ description: `${version.plan.name} plan, ${cycle.toLowerCase()}`, amount: planPrice(version, cycle), recurring: true }];
  for (const a of addOns) lines.push({ description: `${a.name}, ${months} month${months > 1 ? "s" : ""}`, amount: a.monthly * months, recurring: true });
  const recurring = lines.reduce((n, l) => n + l.amount, 0);
  if (version.setupFee && !existing?.startedAt) lines.push({ description: "One-time setup fee", amount: version.setupFee, recurring: false });
  if (couponCode && discountPercent) fail(409, "Use either a coupon or a discount, not both");
  const used = couponCode ? await couponDiscount(couponCode, school.id, recurring) : null;
  const discount = used?.discount ?? Math.round((recurring * discountPercent) / 100);
  const keepTrial = existing?.status === "TRIAL";
  const data = { cycle, discountPercent, couponCode: used?.coupon.code ?? null, ...(keepTrial ? {} : { status: "PENDING", planVersionId: version.id }) };
  const sub = await prisma.subscription.upsert({ where: { schoolId: school.id }, create: { schoolId: school.id, planVersionId: version.id, status: "PENDING", ...data }, update: data });
  await prisma.subscriptionAddOn.updateMany({ where: { subscriptionId: sub.id, status: { in: ["PENDING", "ACTIVE"] } }, data: { status: "ENDED" } });
  if (addOns.length) await prisma.subscriptionAddOn.createMany({ data: addOns.map((a) => ({ subscriptionId: sub.id, addOnId: a.id })) });
  const start = startAt ? new Date(startAt) : new Date();
  const draft = await createInvoice({
    schoolId: school.id, type: "SUBSCRIPTION", lines, discount, couponCode: used?.coupon.code, periodStart: start, periodEnd: addMonths(start, months),
    apply: { kind: "START", planVersionId: version.id, cycle, ...(startAt ? { startAt } : {}) }, by: actor.name,
  });
  if (used) await prisma.couponRedemption.create({ data: { couponId: used.coupon.id, schoolId: school.id, invoiceId: draft.id } });
  await audit(actor, { action: "subscriptions.assign", entity: "subscription", entityId: sub.id, schoolId: school.id, after: { plan: version.plan.name, cycle, addOns: addOns.map((a) => a.name), discount }, reason });
  return issueInvoice(draft.id, actor);
}

const daysLeftRatio = (sub) => Math.max(0, Math.min(1, (sub.periodEnd - Date.now()) / (sub.periodEnd - (sub.periodStart ?? sub.periodEnd - 30 * DAY))));
async function requirePaying(schoolId) {
  const sub = await loadSub(schoolId);
  if (!sub || !["ACTIVE", "DUE"].includes(sub.status)) fail(409, "This needs an active, paid subscription");
  return sub;
}

async function quoteUpgrade(schoolId, planId) {
  const sub = await requirePaying(schoolId);
  const version = await paidVersion(planId);
  if (version.plan.status !== "PUBLISHED") fail(409, "Publish the plan first");
  if (version.plan.isCustom && version.plan.schoolId !== schoolId) fail(409, "This custom plan belongs to another school");
  const diff = planPrice(version, sub.cycle) - planPrice(sub.planVersion, sub.cycle);
  if (diff <= 0) fail(409, "Choose a higher plan, or use downgrade");
  const net = Math.round(diff * daysLeftRatio(sub) * (1 - activeDiscount(sub) / 100));
  return { sub, version, amount: net, daysLeft: Math.ceil((sub.periodEnd - Date.now()) / DAY) };
}
async function upgrade(schoolId, planId, actor, reason) {
  const { sub, version, amount, daysLeft } = await quoteUpgrade(schoolId, planId);
  if (await prisma.invoice.count({ where: { schoolId, type: "UPGRADE", status: { in: OPEN } } })) fail(409, "There is already an unpaid upgrade invoice");
  const draft = await createInvoice({
    schoolId, type: "UPGRADE", by: actor.name, periodStart: new Date(), periodEnd: sub.periodEnd, apply: { kind: "UPGRADE", planVersionId: version.id },
    lines: [{ description: `Upgrade from ${sub.planVersion.plan.name} to ${version.plan.name}, ${daysLeft} days left in the cycle`, amount, recurring: false }],
  });
  await audit(actor, { action: "subscriptions.upgrade", entity: "subscription", entityId: sub.id, schoolId, before: { plan: sub.planVersion.plan.name }, after: { plan: version.plan.name, charge: amount }, reason });
  return issueInvoice(draft.id, actor);
}

async function downgrade(schoolId, planId, cycle, actor, reason) {
  const sub = await requirePaying(schoolId);
  const version = await paidVersion(planId, sub.periodEnd);
  if (version.plan.status !== "PUBLISHED") fail(409, "Publish the plan first");
  if (await prisma.invoice.count({ where: { schoolId, type: "RENEWAL", status: { in: OPEN } } })) fail(409, "The renewal invoice is already issued. Cancel it with a credit note first.");
  const [usage, branches] = await Promise.all([prisma.schoolUsage.findUnique({ where: { schoolId } }), prisma.branch.count({ where: { schoolId } })]);
  const { limits } = await schoolAccess(schoolId);
  const used = { students: usage?.students ?? 0, staff: (usage?.staff ?? 0) + (usage?.teachers ?? 0), branches, storageGb: Math.ceil((usage?.storageMb ?? 0) / 1024) };
  // Add-ons stay, so their extra limits still count.
  const over = LIMITS.filter((k) => used[k] > version[k] + (limits[k] - sub.planVersion[k]));
  if (over.length) fail(409, `Usage is above the new limits: ${over.map((k) => `${k} ${used[k]} of ${version[k]}`).join(", ")}`);
  await prisma.subscription.update({ where: { schoolId }, data: { nextPlanId: planId, nextCycle: cycle ?? sub.cycle, nextAt: sub.periodEnd } });
  await audit(actor, { action: "subscriptions.downgrade", entity: "subscription", entityId: sub.id, schoolId, before: { plan: sub.planVersion.plan.name }, after: { plan: version.plan.name, from: sub.periodEnd }, reason });
}

async function buyAddOn(schoolId, addOnId, quantity, actor, reason) {
  const sub = await requirePaying(schoolId);
  const addOn = await prisma.addOn.findFirst({ where: { id: addOnId, active: true } });
  if (!addOn) fail(404, "Add-on not found");
  if (addOn.moduleKey && sub.addOns.some((a) => a.addOnId === addOnId && a.status !== "ENDED")) fail(409, "The school already has this add-on");
  const amount = Math.round(addOn.monthly * MONTHS[sub.cycle] * quantity * daysLeftRatio(sub) * (1 - activeDiscount(sub) / 100));
  const item = await prisma.subscriptionAddOn.create({ data: { subscriptionId: sub.id, addOnId, quantity } });
  const draft = await createInvoice({
    schoolId, type: "ADDON", by: actor.name, periodStart: new Date(), periodEnd: sub.periodEnd, apply: { kind: "ADDON", itemId: item.id },
    lines: [{ description: `${addOn.name}${quantity > 1 ? ` x ${quantity}` : ""}, until ${showDate(sub.periodEnd)}`, amount, recurring: false }],
  });
  await audit(actor, { action: "subscriptions.addon", entity: "subscription", entityId: sub.id, schoolId, after: { addOn: addOn.name, quantity, amount }, reason });
  return issueInvoice(draft.id, actor);
}

/** Renewal invoice for the next period, at the price that will apply then. */
async function renewalInvoice(sub, actor) {
  const cycle = sub.nextCycle ?? sub.cycle;
  const version = await currentVersion(sub.nextPlanId ?? sub.planVersion.planId, sub.periodEnd);
  const months = MONTHS[cycle];
  const lines = [{ description: `${version.plan.name} plan, ${cycle.toLowerCase()} renewal`, amount: planPrice(version, cycle), recurring: true }];
  for (const a of sub.addOns.filter((x) => x.status === "ACTIVE")) lines.push({ description: `${a.addOn.name}${a.quantity > 1 ? ` x ${a.quantity}` : ""}`, amount: a.addOn.monthly * months * a.quantity, recurring: true });
  const subtotal = lines.reduce((n, l) => n + l.amount, 0);
  const draft = await createInvoice({
    schoolId: sub.schoolId, type: "RENEWAL", lines, discount: Math.round((subtotal * activeDiscount(sub, sub.periodEnd)) / 100),
    periodStart: sub.periodEnd, periodEnd: addMonths(sub.periodEnd, months), dueAt: sub.periodEnd, apply: { kind: "RENEW", planVersionId: version.id }, by: actor?.name ?? "System",
  });
  return issueInvoice(draft.id, actor);
}

onApproved("TRIAL_EXTENSION", async ({ schoolId, payload, approver, reason }) => {
  const sub = await prisma.subscription.findUnique({ where: { schoolId } });
  if (!sub?.trialEndsAt || !["TRIAL", "EXPIRED"].includes(sub.status) || sub.startedAt) fail(409, "This school is not in a trial");
  const trialEndsAt = addDays(Math.max(sub.trialEndsAt, Date.now()), payload.days);
  await prisma.subscription.update({ where: { schoolId }, data: { trialEndsAt, status: "TRIAL" } });
  const school = await prisma.school.findUnique({ where: { id: schoolId } });
  if (school.status === "SUSPENDED") await changeStatus(schoolId, "TRIAL", { actor: approver, reason });
  await subEvent(schoolId, "TRIAL_EXTENDED", `${payload.days} days`, 0, 0, approver, reason);
  await audit(approver, { action: "subscriptions.trial_extend", entity: "subscription", entityId: sub.id, schoolId, before: { trialEndsAt: sub.trialEndsAt }, after: { trialEndsAt }, reason });
});
onApproved("PLAN_ASSIGN", async ({ schoolId, payload, actor, reason }) => {
  const school = await prisma.school.findUnique({ where: { id: schoolId } });
  return assignPlan(school, payload, actor, reason);
});

module.exports = {
  MONTHS, PAYING, OPEN, balance, mrrOf, loadSub, subInclude, currentVersion, planPrice, subEvent, createInvoice, issueInvoice, ensureLink, verifyPayment, reversePayment,
  syncLink, recordOnline, sendRefund, startTrial, assignPlan, quoteUpgrade, upgrade, downgrade, buyAddOn, renewalInvoice, payText, statusOf, settleStatus,
};
