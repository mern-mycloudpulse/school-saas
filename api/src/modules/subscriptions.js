const prisma = require("../config/prisma");
const { router, sendCsv } = require("../lib/http");
const { fail, z, text, optionalText, reason, uuid, paise, paging, contains, startOfDay, addDays } = require("../lib/util");
const { allow, fresh, schoolFor } = require("../lib/auth");
const { audit } = require("../lib/audit");
const { getSettings } = require("../lib/settings");
const { requestApproval, onApproved } = require("../lib/approvals");
const { changeStatus } = require("../services/schools");
const B = require("../services/billing");
const { TRIAL_PLAN } = require("../data/defaults");

const r = router();
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
const terms = z.object({
  monthly: paise, quarterly: paise, annual: paise, setupFee: paise,
  students: z.coerce.number().int().min(1), staff: z.coerce.number().int().min(1), branches: z.coerce.number().int().min(1), storageGb: z.coerce.number().int().min(1), smsCredits: z.coerce.number().int().min(0),
  modules: z.array(z.string()).min(1),
});

async function checkModules(keys) {
  const all = await prisma.erpModule.findMany();
  const set = new Set([...keys, ...all.filter((m) => m.group === "CORE").map((m) => m.key)]);
  for (const k of set) {
    const m = all.find((x) => x.key === k) ?? fail(400, "Unknown module");
    const missing = m.needs.filter((n) => !set.has(n));
    if (missing.length) fail(400, `${m.name} also needs ${missing.map((n) => all.find((x) => x.key === n).name).join(", ")}`);
  }
  return [...set];
}

r.get("/plans", allow("subscriptions.view", "modules.view"), async (req) => {
  const plans = await prisma.plan.findMany({ include: { versions: { orderBy: { version: "desc" }, include: { _count: { select: { subscriptions: true } } } } }, orderBy: [{ isCustom: "asc" }, { sort: "asc" }] });
  const now = new Date();
  const { subscriptions } = await getSettings();
  return plans.map((p) => {
    const current = p.versions.find((v) => v.effectiveFrom <= now) ?? p.versions.at(-1);
    return { ...p, isTrial: p.key === TRIAL_PLAN, trialDays: p.key === TRIAL_PLAN ? subscriptions.trialDays : undefined, current, upcoming: p.versions.find((v) => v.effectiveFrom > now) ?? null, schools: p.versions.reduce((n, v) => n + v._count.subscriptions, 0) };
  });
});
const planBody = terms.extend({ name: text(60), description: text(200), supportLevel: z.enum(["STANDARD", "PRIORITY"]), whiteLabel: z.boolean().default(false) });
r.post("/plans", allow("plans.edit"), async (req) => {
  const { name, description, supportLevel, whiteLabel, ...v } = planBody.parse(req.body);
  v.modules = await checkModules(v.modules);
  const key = slug(name);
  if (await prisma.plan.count({ where: { key } })) fail(409, "A plan with this name already exists");
  const plan = await prisma.plan.create({ data: { key, name, description, supportLevel, whiteLabel, sort: 50, versions: { create: { version: 1, createdBy: req.actor.name, ...v } } } });
  await audit(req.actor, { action: "plans.create", entity: "plan", entityId: plan.id, after: { name, ...v } });
  return { id: plan.id };
});
// A change makes a new version. Running cycles keep the version they were sold with.
r.put("/plans/:id", allow("plans.edit"), async (req) => {
  const { effectiveFrom, reason: why, name, description, supportLevel, whiteLabel, ...v } = planBody.extend({ effectiveFrom: z.coerce.date().nullish(), reason }).parse(req.body);
  v.modules = await checkModules(v.modules);
  const plan = await prisma.plan.findUnique({ where: { id: uuid.parse(req.params.id) }, include: { versions: { orderBy: { version: "desc" }, take: 1, include: { _count: { select: { subscriptions: true } } } } } });
  if (!plan) fail(404, "Plan not found");
  if (plan.key === TRIAL_PLAN) Object.assign(v, { monthly: 0, quarterly: 0, annual: 0, setupFee: 0 });
  const last = plan.versions[0];
  const from = effectiveFrom && effectiveFrom > new Date() ? effectiveFrom : new Date();
  if (last.effectiveFrom > new Date()) fail(409, "A change is already scheduled for this plan");
  await prisma.plan.update({ where: { id: plan.id }, data: { name, description, supportLevel, whiteLabel } });
  if (plan.status === "DRAFT" && !last._count.subscriptions) await prisma.planVersion.update({ where: { id: last.id }, data: v });
  else await prisma.planVersion.create({ data: { planId: plan.id, version: last.version + 1, createdBy: req.actor.name, effectiveFrom: from, ...v } });
  const { _count, ...before } = last;
  await audit(req.actor, { action: "plans.edit", entity: "plan", entityId: plan.id, before, after: { name, effectiveFrom: from, ...v }, reason: why });
});
r.post("/plans/:id/status", allow("plans.edit"), async (req) => {
  const { status } = z.object({ status: z.enum(["PUBLISHED", "RETIRED"]) }).parse(req.body);
  const plan = await prisma.plan.findUnique({ where: { id: uuid.parse(req.params.id) } });
  if (plan.key === TRIAL_PLAN) fail(409, "The free trial plan is always on");
  await prisma.plan.update({ where: { id: plan.id }, data: { status } });
  await audit(req.actor, { action: `plans.${status === "RETIRED" ? "retire" : "publish"}`, entity: "plan", entityId: plan.id, before: { status: plan.status }, after: { status } });
});
r.delete("/plans/:id", allow("plans.edit"), async (req) => {
  const id = uuid.parse(req.params.id);
  if (await prisma.subscription.count({ where: { planVersion: { planId: id } } })) fail(409, "Schools use this plan. Retire it instead.");
  const plan = await prisma.plan.findUnique({ where: { id } });
  if (plan.status !== "DRAFT") fail(409, "Only a draft plan can be deleted. Retire it instead.");
  await prisma.$transaction([prisma.planVersion.deleteMany({ where: { planId: id } }), prisma.plan.delete({ where: { id } }), audit(req.actor, { action: "plans.delete", entity: "plan", entityId: id, before: { name: plan.name } })]);
});

onApproved("CUSTOM_PLAN", async ({ schoolId, payload, approver, reason: why }) => {
  const { name, description, supportLevel, whiteLabel, ...v } = payload;
  const plan = await prisma.plan.create({ data: { key: `custom-${slug(name)}-${Date.now().toString(36)}`, name, description, supportLevel, whiteLabel, isCustom: true, schoolId, status: "PUBLISHED", sort: 99, versions: { create: { version: 1, createdBy: approver.name, ...v } } } });
  await audit(approver, { action: "plans.custom", entity: "plan", entityId: plan.id, schoolId, after: payload, reason: why });
});
r.post("/plans/custom", allow("subscriptions.manage"), async (req) => {
  const { schoolId, reason: why, ...b } = planBody.extend({ schoolId: uuid, reason }).parse(req.body);
  const s = await schoolFor(req, schoolId);
  b.modules = await checkModules(b.modules);
  return requestApproval(req.actor, { type: "CUSTOM_PLAN", title: `Custom plan "${b.name}" for ${s.name}`, payload: b, reason: why, permission: "owner.approve", schoolId });
});

// Add-ons and coupons.
r.get("/addons", allow("subscriptions.view"), () => prisma.addOn.findMany({ orderBy: { createdAt: "asc" } }));
const addOnBody = z.object({ name: text(80), monthly: paise, moduleKey: optionalText(40), limitKey: z.enum(["students", "staff", "branches", "storageGb", "smsCredits"]).nullish(), limitQty: z.coerce.number().int().min(0).default(0), active: z.boolean().default(true) })
  .refine((b) => Boolean(b.moduleKey) !== Boolean(b.limitKey), "Choose either a module or a limit").refine((b) => !b.limitKey || b.limitQty > 0, "Enter how much the add-on adds");
r.post("/addons", allow("plans.edit"), async (req) => {
  const b = addOnBody.parse(req.body);
  const key = slug(b.name);
  if (await prisma.addOn.count({ where: { key } })) fail(409, "An add-on with this name already exists");
  const row = await prisma.addOn.create({ data: { key, ...b } });
  await audit(req.actor, { action: "addons.create", entity: "addon", entityId: row.id, after: b });
});
r.put("/addons/:id", allow("plans.edit"), async (req) => {
  const b = z.object({ name: text(80), monthly: paise, active: z.boolean() }).parse(req.body);
  const before = await prisma.addOn.findUnique({ where: { id: uuid.parse(req.params.id) } });
  await prisma.addOn.update({ where: { id: before.id }, data: b });
  await audit(req.actor, { action: "addons.edit", entity: "addon", entityId: before.id, before, after: b });
});
r.get("/coupons", allow("subscriptions.view"), () => prisma.coupon.findMany({ include: { _count: { select: { uses: true } } }, orderBy: { createdAt: "desc" } }));
onApproved("COUPON", async ({ payload, approver, reason: why }) => {
  const row = await prisma.coupon.create({ data: { ...payload, validFrom: new Date(payload.validFrom), validUntil: new Date(payload.validUntil), createdBy: approver.name } });
  await audit(approver, { action: "coupons.create", entity: "coupon", entityId: row.id, after: payload, reason: why });
});
r.post("/coupons", allow("coupons.manage"), async (req) => {
  const { reason: why, ...b } = z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{4,20}$/, "Use 4 to 20 letters and numbers"), kind: z.enum(["PERCENT", "FIXED"]), value: z.coerce.number().int().min(1), validFrom: z.coerce.date(), validUntil: z.coerce.date(), maxUses: z.coerce.number().int().min(1).max(10_000), reason }).parse(req.body);
  if (b.kind === "PERCENT" && b.value > 100) fail(400, "A percentage cannot be above 100");
  if (b.validUntil <= b.validFrom) fail(400, "The end date must be after the start date");
  if (await prisma.coupon.count({ where: { code: b.code } })) fail(409, "This code already exists");
  const { billing } = await getSettings();
  // A fixed amount has no percentage to compare, so it always goes to the Owner.
  const big = b.kind === "FIXED" || b.value > billing.discountLimit;
  return requestApproval(req.actor, { type: "COUPON", title: `Coupon ${b.code}: ${b.kind === "PERCENT" ? `${b.value}%` : `₹${b.value / 100}`} off`, payload: b, reason: why, permission: big ? "owner.approve" : "coupons.manage" });
});
r.post("/coupons/:id/stop", allow("coupons.manage"), async (req) => {
  await prisma.coupon.update({ where: { id: uuid.parse(req.params.id) }, data: { active: false } });
  await audit(req.actor, { action: "coupons.stop", entity: "coupon", entityId: req.params.id });
});

r.get("/subscriptions", allow("subscriptions.view"), async (req, res) => {
  const { q, status, plan, due } = req.query;
  const now = startOfDay();
  const where = {
    AND: [{ school: { AND: [req.schoolScope, { status: { not: "DELETED" } }] } },
      q ? { school: { OR: [{ name: contains(q) }, { code: contains(q) }] } } : {},
      status ? { status: { in: String(status).split(",") } } : {}, plan ? { planVersion: { plan: { key: String(plan) } } } : {},
      due ? { status: { in: ["ACTIVE", "DUE"] }, periodEnd: { gte: now, lte: addDays(now, Number(due) || 30) } } : {}],
  };
  const include = { ...B.subInclude, school: { select: { id: true, name: true, code: true, status: true, isTest: true } } };
  const shape = (s) => ({ id: s.id, school: s.school, plan: s.planVersion.plan.name, cycle: s.cycle, status: s.status, trialEndsAt: s.trialEndsAt, periodEnd: s.periodEnd, autoRenew: s.autoRenew, nextPlanId: s.nextPlanId, cancelAt: s.cancelAt, addOns: s.addOns.filter((a) => a.status === "ACTIVE").length, mrr: req.actor.can("reports.revenue") ? B.mrrOf(s) : undefined });
  const orderBy = [{ periodEnd: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }];
  if (req.query.format === "csv") return sendCsv(req, res, "subscriptions", (await prisma.subscription.findMany({ where, include, orderBy })).map(shape).map((s) => ({ School: s.school.name, Code: s.school.code, Plan: s.plan, Cycle: s.cycle, Status: s.status, "Trial ends": s.trialEndsAt, "Renews on": s.periodEnd })));
  const p = paging(req.query);
  const [rows, total] = await Promise.all([prisma.subscription.findMany({ where, include, orderBy, skip: p.skip, take: p.take }), prisma.subscription.count({ where })]);
  return { rows: rows.map(shape), total };
});
r.get("/subscriptions/:schoolId/history", allow("subscriptions.view"), async (req) => {
  const s = await schoolFor(req, uuid.parse(req.params.schoolId));
  const rows = await prisma.subscriptionEvent.findMany({ where: { schoolId: s.id }, orderBy: { effectiveAt: "desc" } });
  return req.actor.can("reports.revenue") ? rows : rows.map(({ mrrBefore, mrrAfter, ...x }) => x);
});

r.post("/subscriptions/:schoolId/trial", allow("subscriptions.assign"), async (req) => {
  const b = z.object({ planId: uuid.nullish(), reason: optionalText(300) }).parse(req.body);
  await B.startTrial(await schoolFor(req, uuid.parse(req.params.schoolId)), b.planId, req.actor, b.reason);
});
r.post("/subscriptions/:schoolId/extend", allow("subscriptions.assign"), async (req) => {
  const b = z.object({ days: z.coerce.number().int().min(1).max(90), reason }).parse(req.body);
  const s = await schoolFor(req, uuid.parse(req.params.schoolId));
  const { subscriptions } = await getSettings();
  const past = await prisma.subscriptionEvent.findMany({ where: { schoolId: s.id, type: "TRIAL_EXTENDED" } });
  const total = past.reduce((n, e) => n + (Number.parseInt(e.detail, 10) || 0), 0) + b.days;
  return requestApproval(req.actor, { type: "TRIAL_EXTENSION", title: `Extend trial of ${s.name} by ${b.days} days`, payload: { days: b.days }, reason: b.reason, permission: total <= subscriptions.maxTrialExtensionDays ? "subscriptions.assign" : "subscriptions.manage", schoolId: s.id });
});
r.post("/subscriptions/:schoolId/assign", allow("subscriptions.assign"), async (req) => {
  const { reason: why, ...b } = z.object({ planId: uuid, cycle: z.enum(["MONTHLY", "QUARTERLY", "ANNUAL"]), addOnIds: z.array(uuid).default([]), couponCode: optionalText(20), discountPercent: z.coerce.number().int().min(0).max(100).default(0), startAt: z.coerce.date().nullish(), reason: optionalText(300) }).parse(req.body);
  const s = await schoolFor(req, uuid.parse(req.params.schoolId));
  const { billing } = await getSettings();
  if (b.discountPercent && !req.actor.can("discounts.give")) fail(403, "You cannot give discounts");
  if (b.startAt && b.startAt > startOfDay()) b.startAt = null;
  const special = b.discountPercent > billing.discountLimit || b.startAt;
  if ((special || b.discountPercent) && !why) fail(400, "Give a reason for the discount or earlier start date");
  if (!special) return { invoiceId: (await B.assignPlan(s, b, req.actor, why)).id };
  return requestApproval(req.actor, { type: "PLAN_ASSIGN", title: `Plan for ${s.name}${b.discountPercent ? ` with ${b.discountPercent}% discount` : ""}${b.startAt ? ", backdated" : ""}`, payload: b, reason: why, permission: "owner.approve", schoolId: s.id });
});
r.get("/subscriptions/:schoolId/quote", allow("subscriptions.manage"), async (req) => {
  await schoolFor(req, uuid.parse(req.params.schoolId));
  const q = await B.quoteUpgrade(req.params.schoolId, uuid.parse(req.query.planId));
  return { amount: q.amount, daysLeft: q.daysLeft };
});
const change = z.object({ planId: uuid, cycle: z.enum(["MONTHLY", "QUARTERLY", "ANNUAL"]).nullish(), reason });
r.post("/subscriptions/:schoolId/upgrade", allow("subscriptions.manage"), async (req) => {
  const b = change.parse(req.body);
  const s = await schoolFor(req, uuid.parse(req.params.schoolId));
  return { invoiceId: (await B.upgrade(s.id, b.planId, req.actor, b.reason)).id };
});
r.post("/subscriptions/:schoolId/downgrade", allow("subscriptions.manage"), async (req) => {
  const b = change.parse(req.body);
  const s = await schoolFor(req, uuid.parse(req.params.schoolId));
  await B.downgrade(s.id, b.planId, b.cycle, req.actor, b.reason);
});
r.post("/subscriptions/:schoolId/addon", allow("subscriptions.manage"), async (req) => {
  const b = z.object({ addOnId: uuid, quantity: z.coerce.number().int().min(1).max(100).default(1), reason: optionalText(300) }).parse(req.body);
  const s = await schoolFor(req, uuid.parse(req.params.schoolId));
  return { invoiceId: (await B.buyAddOn(s.id, b.addOnId, b.quantity, req.actor, b.reason)).id };
});
r.post("/subscriptions/:schoolId/auto-renew", allow("subscriptions.manage"), async (req) => {
  const { autoRenew } = z.object({ autoRenew: z.boolean() }).parse(req.body);
  const s = await schoolFor(req, uuid.parse(req.params.schoolId));
  await prisma.subscription.update({ where: { schoolId: s.id }, data: { autoRenew } });
  await audit(req.actor, { action: "subscriptions.auto_renew", entity: "subscription", schoolId: s.id, after: { autoRenew } });
});
r.post("/subscriptions/:schoolId/cancel", allow("subscriptions.manage"), fresh, async (req) => {
  const b = z.object({ reason }).parse(req.body);
  const s = await schoolFor(req, uuid.parse(req.params.schoolId));
  const sub = await prisma.subscription.findUnique({ where: { schoolId: s.id } });
  if (!sub || ["CANCELLED", "PENDING"].includes(sub.status)) fail(409, "There is no subscription to cancel");
  if (sub.status === "TRIAL") {
    await prisma.subscription.update({ where: { id: sub.id }, data: { status: "CANCELLED" } });
    await changeStatus(s.id, "CANCELLED", { actor: req.actor, reason: b.reason });
    return { message: "Trial cancelled" };
  }
  await prisma.subscription.update({ where: { id: sub.id }, data: { cancelAt: sub.periodEnd, autoRenew: false } });
  await audit(req.actor, { action: "subscriptions.cancel", entity: "subscription", entityId: sub.id, schoolId: s.id, after: { cancelAt: sub.periodEnd }, reason: b.reason });
  return { cancelAt: sub.periodEnd };
});
r.post("/subscriptions/:schoolId/keep", allow("subscriptions.manage"), async (req) => {
  const s = await schoolFor(req, uuid.parse(req.params.schoolId));
  await prisma.subscription.update({ where: { schoolId: s.id }, data: { cancelAt: null, autoRenew: true, nextPlanId: null, nextCycle: null, nextAt: null } });
  await audit(req.actor, { action: "subscriptions.keep", entity: "subscription", schoolId: s.id });
});

module.exports = { routes: r };
