const crypto = require("node:crypto");
const prisma = require("../config/prisma");
const { router, sendCsv } = require("../lib/http");
const { fail, z, email, phone, text, optionalText, reason, uuid, paging, sorting, contains } = require("../lib/util");
const { allow, fresh, schoolFor, rateLimit } = require("../lib/auth");
const { audit } = require("../lib/audit");
const { getSettings } = require("../lib/settings");
const { requestApproval } = require("../lib/approvals");
const { notify, notifySchool, notifyTeam, later } = require("../lib/mail");
const { rawFile, saveFile, sendFile } = require("../lib/files");
const { ONBOARDING } = require("../data/defaults");
const { changeStatus, completeStep, inviteSchoolUser } = require("../services/schools");
const { computeAccess, accessInclude } = require("../services/modules");
const { mrrOf, subInclude } = require("../services/billing");

const r = router();
const open = router(); // public registration, no sign-in

const TYPES = ["Pre-school", "Primary", "Secondary", "Senior Secondary", "K-12", "Other"];
const BOARDS = ["CBSE", "ICSE", "State Board", "IB", "Cambridge", "Other"];
const SUSPEND_REASONS = ["Non-payment", "Policy violation", "Security issue", "School request"];

const count = z.coerce.number().int().min(0).max(100_000).default(0);
const details = {
  name: text(150), type: z.enum(TYPES), board: z.enum(BOARDS), registrationNumber: optionalText(60),
  address: text(300), city: text(80), state: text(80), pincode: optionalText(10), phone, email, website: optionalText(200),
  approxStudents: count, approxStaff: count, planInterest: optionalText(60),
  billingName: optionalText(150), billingAddress: optionalText(300),
  taxNumber: optionalText(20).refine((v) => !v || /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/i.test(v), "Enter a valid GST number").transform((v) => v?.toUpperCase() ?? null),
};
const admin = z.object({ name: text(100), email, phone, designation: optionalText(80) });
const subdomain = z.string().trim().toLowerCase().regex(/^[a-z0-9]([a-z0-9-]{1,38}[a-z0-9])$/, "Use 3 to 40 letters, numbers or hyphens");
const createBody = z.object({
  ...details, subdomain: subdomain.nullish(), branches: z.array(z.object({ name: text(100), city: text(80) })).max(50).default([]),
  admin, consentBy: text(100), consent: z.literal(true, { error: "Consent is required" }), isTest: z.boolean().default(false), confirmDuplicate: z.boolean().default(false),
});

async function duplicates(b) {
  return prisma.school.findMany({
    where: {
      status: { not: "DELETED" },
      OR: [
        { name: { equals: b.name, mode: "insensitive" }, city: { equals: b.city, mode: "insensitive" } },
        ...(b.registrationNumber ? [{ registrationNumber: b.registrationNumber }] : []),
        { users: { some: { OR: [{ phone: b.admin.phone }, { email: b.admin.email }] } } },
      ],
    },
    select: { id: true, name: true, code: true, city: true, status: true },
  });
}

async function createSchool(b, source, actor) {
  if (await prisma.schoolUser.count({ where: { OR: [{ email: b.admin.email }, { phone: b.admin.phone }] } })) fail(409, "The admin's email or phone already belongs to another school account");
  if (await prisma.platformUser.count({ where: { email: b.admin.email } })) fail(409, "This email belongs to the platform team. Use the school's own email.");
  const base = b.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "school";
  let sub = b.subdomain;
  if (sub && (await prisma.reservedIdentifier.count({ where: { value: sub } }))) fail(409, "This subdomain is taken");
  if (!sub) sub = base.length >= 3 && !(await prisma.reservedIdentifier.count({ where: { value: base } })) ? base : `${base}-${crypto.randomInt(1000, 9999)}`;
  const { consent, confirmDuplicate, branches, admin: person, subdomain: _s, ...data } = b;
  const id = crypto.randomUUID();
  return prisma.$transaction(async (db) => {
    const { last } = await db.numberSeries.upsert({ where: { key: "SCHOOL" }, create: { key: "SCHOOL", last: 1001 }, update: { last: { increment: 1 } } });
    const code = `SCH${last}`;
    await db.reservedIdentifier.createMany({ data: [{ value: code, kind: "CODE", schoolId: id }, { value: sub, kind: "SUBDOMAIN", schoolId: id }] });
    const school = await db.school.create({
      data: {
        ...data, id, code, subdomain: sub, source, consentAt: new Date(),
        branches: { create: [{ name: "Main campus", city: b.city, isMain: true }, ...branches] },
        users: { create: { ...person, isOwner: true } },
        usage: { create: {} },
        onboarding: { create: ONBOARDING.map(([key, label], sort) => ({ key, label, sort })) },
        statusHistory: { create: { to: "REGISTERED", reason: source === "SELF" ? "Self-registration" : "Added by the platform team", by: actor?.name ?? person.name } },
      },
    });
    await audit(actor ?? { name: person.name, roles: [] }, { action: "schools.create", entity: "school", entityId: id, schoolId: id, after: { code, name: b.name, source, consentBy: b.consentBy } }, db);
    return school;
  });
}

const listWhere = (req) => {
  const { q, status, plan, state, board, tag, test, stage } = req.query;
  const f = [];
  if (q) f.push({ OR: [{ name: contains(q) }, { code: contains(q) }, { city: contains(q) }, { email: contains(q) }] });
  if (status) f.push({ status: { in: String(status).split(",") } });
  else f.push({ status: { notIn: ["DELETED"] } });
  if (plan) f.push({ subscription: { planVersion: { plan: { key: String(plan) } } } });
  if (state) f.push({ state: String(state) });
  if (board) f.push({ board: String(board) });
  if (tag) f.push({ tags: { has: String(tag) } });
  if (test === "no") f.push({ isTest: false });
  if (stage === "incomplete") f.push({ onboarding: { some: { doneAt: null } } });
  if (stage === "complete") f.push({ onboarding: { every: { doneAt: { not: null } } } });
  return { AND: [req.schoolScope, ...f] };
};

r.get("/schools", allow("schools.view"), async (req, res) => {
  const where = listWhere(req);
  const orderBy = sorting(req.query, ["name", "code", "status", "state", "createdAt"], { createdAt: "desc" });
  const include = { subscription: { include: subInclude }, onboarding: { select: { doneAt: true } }, usage: { select: { students: true } } };
  const money = req.actor.can("reports.revenue");
  const shape = (s) => ({
    id: s.id, code: s.code, name: s.name, city: s.city, state: s.state, board: s.board, status: s.status, isTest: s.isTest, flagged: s.flagged, tags: s.tags, createdAt: s.createdAt,
    plan: s.subscription && s.subscription.status !== "PENDING" ? s.subscription.planVersion.plan.name : null, periodEnd: s.subscription?.periodEnd ?? s.subscription?.trialEndsAt,
    students: s.usage?.students ?? 0, onboarded: s.onboarding.filter((o) => o.doneAt).length, steps: s.onboarding.length, mrr: money ? mrrOf(s.subscription) : undefined,
  });
  if (req.query.format === "csv") {
    const rows = (await prisma.school.findMany({ where, orderBy, include })).map(shape);
    return sendCsv(req, res, "schools", rows.map((s) => ({ Code: s.code, Name: s.name, City: s.city, State: s.state, Board: s.board, Status: s.status, Plan: s.plan, Students: s.students, Registered: s.createdAt })));
  }
  const p = paging(req.query);
  const [rows, total] = await Promise.all([prisma.school.findMany({ where, orderBy, include, skip: p.skip, take: p.take }), prisma.school.count({ where })]);
  return { rows: rows.map(shape), total };
});
r.get("/schools/options", async (req) => {
  const [schools, states] = await Promise.all([
    prisma.school.findMany({ where: { AND: [req.schoolScope, { status: { not: "DELETED" } }] }, select: { id: true, name: true, code: true, status: true }, orderBy: { name: "asc" }, take: 2000 }),
    prisma.school.findMany({ distinct: ["state"], select: { state: true }, orderBy: { state: "asc" } }),
  ]);
  return { schools, states: states.map((s) => s.state), types: TYPES, boards: BOARDS, suspendReasons: SUSPEND_REASONS };
});

r.post("/schools", allow("schools.create"), async (req) => {
  const b = createBody.parse(req.body);
  const same = await duplicates(b);
  if (same.length && !b.confirmDuplicate) return { duplicate: true, matches: same };
  const school = await createSchool(b, "PLATFORM", req.actor);
  if (same.length) await prisma.schoolNote.create({ data: { schoolId: school.id, author: req.actor.name, body: `Possible duplicate of ${same.map((s) => `${s.name} (${s.code})`).join(", ")}. Reviewed before creation.` } });
  const owner = await prisma.schoolUser.findFirst({ where: { schoolId: school.id } });
  later(notify("school_registered", owner.email, { name: owner.name, school: school.name, code: school.code }, { schoolId: school.id }));
  return { id: school.id, code: school.code };
});

// Public registration. The admin's email is proven when they open the emailed invite link.
open.get("/register/options", async () => {
  const { branding } = await getSettings();
  const terms = await prisma.legalDocument.findMany({ where: { effectiveAt: { lte: new Date() } }, orderBy: { version: "desc" }, distinct: ["type"], select: { type: true, title: true, body: true, version: true } });
  return { types: TYPES, boards: BOARDS, platformName: branding.platformName, terms };
});
open.post("/register", rateLimit(5, 60), async (req) => {
  const b = createBody.parse({ ...req.body, isTest: false, confirmDuplicate: false, subdomain: undefined });
  const same = await duplicates(b);
  if (same.length) fail(409, "This school or admin looks already registered. Please contact support.");
  const school = await createSchool(b, "SELF", null);
  later(notifySchool(school.id, "school_registered"));
  later(notifyTeam("schools.verify", "New school registration", `${school.name}, ${school.city} (${school.code}) registered and needs verification.`));
  return { code: school.code };
});

r.get("/schools/:id", allow("schools.view"), async (req) => {
  const id = uuid.parse(req.params.id);
  const s = await schoolFor(req, id, {
    ...accessInclude, subscription: { include: subInclude }, branches: { orderBy: { createdAt: "asc" } }, onboarding: { orderBy: { sort: "asc" } }, usage: true,
    users: { orderBy: { createdAt: "asc" }, select: { id: true, name: true, email: true, phone: true, designation: true, role: true, isOwner: true, status: true, lastLoginAt: true } },
    documents: { orderBy: { createdAt: "desc" } }, notes: { orderBy: { createdAt: "desc" } }, statusHistory: { orderBy: { createdAt: "desc" } },
    assignments: { include: { user: { select: { id: true, name: true } } } }, impersonations: { orderBy: { createdAt: "desc" }, take: 20 },
    acceptances: { include: { document: { select: { title: true, version: true, type: true } } } },
  });
  const catalog = await prisma.erpModule.findMany({ orderBy: { sort: "asc" } });
  const pending = await prisma.approval.findMany({ where: { schoolId: id, status: "PENDING" }, select: { id: true, title: true, type: true, requestedBy: true, createdAt: true } });
  const active = s.subscription ? { ...s.subscription, addOns: s.subscription.addOns.filter((a) => a.status === "ACTIVE") } : null;
  const access = computeAccess({ ...s, subscription: active }, catalog);
  if (!req.actor.can("billing.view")) delete s.creditBalance;
  return { ...s, documents: s.documents.map(({ storedName, ...d }) => d), access, pending, mrr: req.actor.can("reports.revenue") ? mrrOf(s.subscription) : undefined };
});

r.get("/schools/:id/timeline", allow("schools.view"), async (req) => {
  const s = await schoolFor(req, uuid.parse(req.params.id));
  const rows = await prisma.auditLog.findMany({ where: { schoolId: s.id }, orderBy: { at: "desc" }, take: 100, select: { id: true, at: true, userName: true, action: true, reason: true, result: true } });
  return rows.map((x) => ({ ...x, id: String(x.id) }));
});

// Legal name, tax number and email need approval once the school is verified.
r.patch("/schools/:id", allow("schools.edit"), async (req) => {
  const s = await schoolFor(req, uuid.parse(req.params.id));
  const { reason: why, ...parsed } = z.object({ ...details, customDomain: optionalText(120), language: z.string().max(5).default("en"), isTest: z.boolean(), reason: optionalText(500) }).partial().parse(req.body);
  // Fields that were not sent stay as they are.
  const b = Object.fromEntries(Object.entries(parsed).filter(([k]) => k in req.body));
  const identity = {};
  if (s.verifiedAt) for (const k of ["name", "taxNumber", "email"]) if (b[k] !== undefined && b[k] !== s[k]) { identity[k] = b[k]; delete b[k]; }
  if (Object.keys(identity).length && !why) fail(400, "Give a reason for changing the legal name, tax number or email");
  await prisma.school.update({ where: { id: s.id }, data: b });
  await audit(req.actor, { action: "schools.edit", entity: "school", entityId: s.id, schoolId: s.id, before: Object.fromEntries(Object.keys(b).map((k) => [k, s[k]])), after: b, reason: why });
  if (!Object.keys(identity).length) return { ok: true };
  return requestApproval(req.actor, { type: "SCHOOL_IDENTITY", title: `Change ${Object.keys(identity).join(", ")} of ${s.name}`, payload: { changes: identity }, reason: why, permission: "schools.manage", schoolId: s.id });
});
r.post("/schools/:id/subdomain", allow("schools.manage"), async (req) => {
  const b = z.object({ subdomain, reason }).parse(req.body);
  const s = await schoolFor(req, uuid.parse(req.params.id));
  const held = await prisma.reservedIdentifier.findUnique({ where: { value: b.subdomain } });
  if (held) fail(409, "This subdomain is taken or was used before");
  await prisma.$transaction([
    prisma.reservedIdentifier.create({ data: { value: b.subdomain, kind: "SUBDOMAIN", schoolId: s.id } }),
    prisma.school.update({ where: { id: s.id }, data: { subdomain: b.subdomain } }),
    audit(req.actor, { action: "schools.subdomain", entity: "school", entityId: s.id, schoolId: s.id, before: { subdomain: s.subdomain }, after: { subdomain: b.subdomain }, reason: b.reason }),
  ]);
});
r.put("/schools/:id/tags", allow("schools.note"), async (req) => {
  const { tags } = z.object({ tags: z.array(text(30)).max(20) }).parse(req.body);
  const s = await schoolFor(req, uuid.parse(req.params.id));
  await prisma.school.update({ where: { id: s.id }, data: { tags: [...new Set(tags)] } });
  await audit(req.actor, { action: "schools.tags", entity: "school", entityId: s.id, schoolId: s.id, before: { tags: s.tags }, after: { tags } });
});
r.post("/schools/:id/notes", allow("schools.note"), async (req) => {
  const { body } = z.object({ body: text(2000) }).parse(req.body);
  const s = await schoolFor(req, uuid.parse(req.params.id));
  return prisma.schoolNote.create({ data: { schoolId: s.id, body, author: req.actor.name } });
});
r.post("/schools/:id/branches", allow("schools.edit"), async (req) => {
  const b = z.object({ name: text(100), city: text(80) }).parse(req.body);
  const s = await schoolFor(req, uuid.parse(req.params.id), { ...accessInclude, branches: true });
  if (s.subscription && s.subscription.status !== "PENDING") {
    const { limits } = computeAccess(s, []);
    if (s.branches.length >= limits.branches) fail(409, `The plan allows ${limits.branches} branch(es). Sell an extra branch add-on or upgrade the plan.`);
  }
  await prisma.branch.create({ data: { schoolId: s.id, ...b } });
  await audit(req.actor, { action: "schools.branch_add", entity: "school", entityId: s.id, schoolId: s.id, after: b });
});
r.post("/schools/:id/onboarding/:key", allow("schools.onboard"), async (req) => {
  const { done } = z.object({ done: z.boolean() }).parse(req.body);
  const s = await schoolFor(req, uuid.parse(req.params.id));
  if (["documents", "plan", "admin"].includes(req.params.key)) fail(409, "This step completes by itself");
  if (done) await completeStep(s.id, req.params.key, req.actor);
  else await prisma.onboardingItem.updateMany({ where: { schoolId: s.id, key: req.params.key }, data: { doneAt: null, doneBy: null } });
  await audit(req.actor, { action: "schools.onboarding", entity: "school", entityId: s.id, schoolId: s.id, after: { step: req.params.key, done } });
});

// Documents and verification.
r.post("/schools/:id/documents", allow("schools.verify", "schools.edit"), rawFile, async (req) => {
  const type = z.enum(["Registration certificate", "Affiliation certificate", "Signatory ID", "Tax certificate", "Other"]).parse(req.query.type);
  const s = await schoolFor(req, uuid.parse(req.params.id));
  const file = await saveFile(req);
  await prisma.schoolDocument.create({ data: { schoolId: s.id, type, ...file } });
  if (s.status === "REGISTERED") await changeStatus(s.id, "PENDING_VERIFICATION", { actor: req.actor, reason: "Documents received" });
  await audit(req.actor, { action: "schools.document_add", entity: "school", entityId: s.id, schoolId: s.id, after: { type, fileName: file.fileName } });
});
r.get("/schools/:id/documents/:docId", allow("schools.verify"), async (req, res) => {
  const s = await schoolFor(req, uuid.parse(req.params.id));
  const d = await prisma.schoolDocument.findFirst({ where: { id: uuid.parse(req.params.docId), schoolId: s.id } });
  if (!d) fail(404, "Document not found");
  await audit(req.actor, { action: "schools.document_view", entity: "document", entityId: d.id, schoolId: s.id });
  await sendFile(res, d.storedName, d.fileName);
});
r.post("/schools/:id/documents/:docId", allow("schools.verify"), async (req) => {
  const b = z.object({ approve: z.boolean(), reason: optionalText(300) }).parse(req.body);
  if (!b.approve && !b.reason) fail(400, "Give a reason for rejecting");
  const s = await schoolFor(req, uuid.parse(req.params.id));
  await prisma.schoolDocument.updateMany({ where: { id: uuid.parse(req.params.docId), schoolId: s.id }, data: { status: b.approve ? "APPROVED" : "REJECTED", reason: b.reason, reviewedBy: req.actor.name, reviewedAt: new Date() } });
  await audit(req.actor, { action: b.approve ? "schools.document_approve" : "schools.document_reject", entity: "document", entityId: req.params.docId, schoolId: s.id, reason: b.reason });
});
r.post("/schools/:id/verify", allow("schools.verify"), async (req) => {
  const b = z.object({ approve: z.boolean(), reason: optionalText(500) }).parse(req.body);
  const s = await schoolFor(req, uuid.parse(req.params.id), { documents: true });
  if (!["REGISTERED", "PENDING_VERIFICATION"].includes(s.status)) fail(409, "This school is already verified");
  if (b.approve) {
    const has = (types) => s.documents.some((d) => d.status === "APPROVED" && types.includes(d.type));
    if (!has(["Registration certificate", "Affiliation certificate"]) || !has(["Signatory ID"])) fail(409, "Approve a registration or affiliation certificate and the signatory's ID first");
    await changeStatus(s.id, "VERIFIED", { actor: req.actor, reason: b.reason ?? "Documents approved" });
    later(notifySchool(s.id, "school_verified"));
  } else {
    if (!b.reason) fail(400, "Tell the school what to correct");
    if (s.status === "REGISTERED") await changeStatus(s.id, "PENDING_VERIFICATION", { actor: req.actor, reason: b.reason });
    else await audit(req.actor, { action: "schools.corrections", entity: "school", entityId: s.id, schoolId: s.id, reason: b.reason });
    later(notifySchool(s.id, "school_corrections", { reason: b.reason }));
  }
});
r.post("/schools/:id/exception", allow("schools.verify"), async (req) => {
  const b = z.object({ reason }).parse(req.body);
  const s = await schoolFor(req, uuid.parse(req.params.id));
  if (s.verifiedAt) fail(409, "This school is already verified");
  return requestApproval(req.actor, { type: "GO_LIVE_EXCEPTION", title: `Let ${s.name} go live before verification`, payload: {}, reason: b.reason, permission: "owner.approve", schoolId: s.id });
});

// Status.
r.post("/schools/:id/suspend", allow("schools.request_suspend", "schools.manage"), async (req) => {
  const b = z.object({ category: z.enum(SUSPEND_REASONS), reason }).parse(req.body);
  const s = await schoolFor(req, uuid.parse(req.params.id));
  if (!["TRIAL", "ACTIVE", "GRACE"].includes(s.status)) fail(409, "Only a live school can be suspended");
  return requestApproval(req.actor, { type: "SCHOOL_SUSPEND", title: `Suspend ${s.name}`, payload: { category: b.category }, reason: b.reason, permission: "schools.manage", schoolId: s.id });
});
r.post("/schools/:id/reactivate", allow("schools.manage"), async (req) => {
  const b = z.object({ reason }).parse(req.body);
  const s = await schoolFor(req, uuid.parse(req.params.id), { subscription: true });
  if (s.status !== "SUSPENDED") fail(409, "This school is not suspended");
  if (await prisma.invoice.count({ where: { schoolId: s.id, status: { in: ["ISSUED", "PARTIAL", "OVERDUE"] }, dueAt: { lt: new Date() } } })) fail(409, "Overdue invoices must be paid first");
  const now = new Date();
  const trial = s.subscription?.status === "TRIAL" && s.subscription.trialEndsAt > now;
  const paid = s.subscription?.periodEnd > now;
  if (!trial && !paid) fail(409, "The subscription has ended. It becomes active when a new invoice is paid.");
  if (paid) await prisma.subscription.update({ where: { schoolId: s.id }, data: { status: "ACTIVE" } });
  await changeStatus(s.id, trial ? "TRIAL" : "ACTIVE", { actor: req.actor, reason: b.reason });
});
r.post("/schools/:id/cancel", allow("schools.manage"), fresh, async (req) => {
  const b = z.object({ reason }).parse(req.body);
  const s = await schoolFor(req, uuid.parse(req.params.id));
  if (await prisma.invoice.count({ where: { schoolId: s.id, status: { in: ["ISSUED", "PARTIAL", "OVERDUE"] } } })) fail(409, "Settle or credit the open invoices first");
  await changeStatus(s.id, "CANCELLED", { actor: req.actor, reason: b.reason });
  await prisma.subscription.updateMany({ where: { schoolId: s.id }, data: { status: "CANCELLED" } });
});
r.post("/schools/:id/delete", allow("schools.delete"), fresh, async (req) => {
  const b = z.object({ reason, waiver: z.boolean().default(false) }).parse(req.body);
  const s = await schoolFor(req, uuid.parse(req.params.id));
  if (s.status !== "ARCHIVED") fail(409, "Only an archived school can be deleted");
  if (s.retentionUntil > new Date()) fail(409, "The retention period has not ended");
  if (!s.exportedAt && !b.waiver) fail(409, "The school has not exported its data. A written waiver is needed.");
  return requestApproval(req.actor, { type: "SCHOOL_DELETE", title: `Permanently delete ${s.name}`, payload: { waiver: b.waiver }, reason: b.reason, permission: "owner.approve", strict: true, schoolId: s.id });
});

// Data export of what the platform holds. School panel data joins when that panel exists.
r.get("/schools/:id/export", allow("schools.manage"), async (req, res) => {
  const s = await schoolFor(req, uuid.parse(req.params.id), { branches: true, statusHistory: true, invoices: true, payments: true, ledger: true, users: { select: { name: true, email: true, phone: true, designation: true, status: true } }, subscription: { include: subInclude } });
  if (["ARCHIVED", "CANCELLED"].includes(s.status)) await prisma.school.update({ where: { id: s.id }, data: { exportedAt: new Date() } });
  await prisma.exportLog.create({ data: { name: `School data: ${s.code}`, filters: {}, rows: 1, user: req.actor.name, userId: req.actor.id } });
  await audit(req.actor, { action: "schools.export", entity: "school", entityId: s.id, schoolId: s.id });
  const { flagged, tags, ...own } = s;
  res.set({ "Content-Type": "application/json", "Content-Disposition": `attachment; filename="${s.code}.json"` }).send(JSON.stringify(own, (k, v) => (typeof v === "bigint" ? String(v) : ["proofFile", "note"].includes(k) ? undefined : v), 2));
});

// School Admin accounts.
r.post("/schools/:id/admins", allow("schools.edit"), async (req) => {
  const b = admin.parse(req.body);
  const s = await schoolFor(req, uuid.parse(req.params.id));
  if (await prisma.schoolUser.count({ where: { OR: [{ email: b.email }, { phone: b.phone }] } })) fail(409, "This email or phone already belongs to a school account");
  if (await prisma.platformUser.count({ where: { email: b.email } })) fail(409, "This email belongs to the platform team");
  const user = await prisma.schoolUser.create({ data: { schoolId: s.id, ...b } });
  await audit(req.actor, { action: "schools.admin_add", entity: "school_user", entityId: user.id, schoolId: s.id, after: b });
  return inviteSchoolUser(user, s);
});
const findAdmin = async (req) => {
  const s = await schoolFor(req, uuid.parse(req.params.id), { users: true });
  return { s, u: s.users.find((x) => x.id === req.params.userId) ?? fail(404, "Admin not found") };
};
r.post("/schools/:id/admins/:userId/invite", allow("schools.edit"), async (req) => {
  const { s, u } = await findAdmin(req);
  if (u.status === "DEACTIVATED") fail(409, "This account is deactivated");
  if (["DELETED", "ARCHIVED"].includes(s.status)) fail(409, "This school is closed");
  await audit(req.actor, { action: "schools.admin_invite", entity: "school_user", entityId: u.id, schoolId: s.id });
  const out = await inviteSchoolUser(u, s);
  // Only a new account may be handed over by link. Active admins get theirs by email.
  return u.status === "INVITED" ? out : { emailed: out.emailed };
});
r.post("/schools/:id/admins/:userId/deactivate", allow("schools.edit"), async (req) => {
  const b = z.object({ reason }).parse(req.body);
  const { s, u } = await findAdmin(req);
  if (u.isOwner) fail(409, "Transfer ownership to another admin first");
  if (!s.users.some((x) => x.id !== u.id && x.status === "ACTIVE")) fail(409, "A school must keep at least one active School Admin");
  await prisma.schoolUser.update({ where: { id: u.id }, data: { status: "DEACTIVATED", inviteTokenHash: null } });
  await audit(req.actor, { action: "schools.admin_deactivate", entity: "school_user", entityId: u.id, schoolId: s.id, reason: b.reason });
});
r.post("/schools/:id/admins/:userId/owner", allow("schools.manage"), fresh, async (req) => {
  const b = z.object({ reason }).parse(req.body);
  const { s, u } = await findAdmin(req);
  if (u.status !== "ACTIVE") fail(409, "The new owner must first open the invite and set a password");
  await prisma.$transaction([
    prisma.schoolUser.updateMany({ where: { schoolId: s.id }, data: { isOwner: false } }),
    prisma.schoolUser.update({ where: { id: u.id }, data: { isOwner: true } }),
    audit(req.actor, { action: "schools.ownership", entity: "school_user", entityId: u.id, schoolId: s.id, after: { owner: u.name }, reason: b.reason }),
  ]);
});
r.put("/schools/:id/assignments", allow("schools.assign"), async (req) => {
  const b = z.object({ userIds: z.array(uuid).max(50) }).parse(req.body);
  const s = await schoolFor(req, uuid.parse(req.params.id));
  await prisma.$transaction([
    prisma.schoolAssignment.deleteMany({ where: { schoolId: s.id } }),
    prisma.schoolAssignment.createMany({ data: b.userIds.map((userId) => ({ userId, schoolId: s.id })) }),
    audit(req.actor, { action: "schools.assign", entity: "school", entityId: s.id, schoolId: s.id, after: b }),
  ]);
});

// Support view ("impersonation"): time-limited, read-only, logged, and the school is told.
r.post("/schools/:id/impersonate", allow("impersonation.start"), async (req) => {
  const b = z.object({ reason, ticketId: uuid.nullish() }).parse(req.body);
  const s = await schoolFor(req, uuid.parse(req.params.id));
  if (b.ticketId && !(await prisma.ticket.count({ where: { id: b.ticketId, schoolId: s.id } }))) fail(400, "That ticket belongs to another school");
  return requestApproval(req.actor, { type: "IMPERSONATION", title: `View ${s.name} as its admin`, payload: { ticketId: b.ticketId ?? null }, reason: b.reason, permission: "schools.manage", strict: true, schoolId: s.id });
});
r.get("/impersonations", allow("impersonation.start"), async (req) => {
  const rows = await prisma.impersonation.findMany({ where: { userId: req.actor.id, status: { not: "ENDED" } }, include: { school: { select: { id: true, name: true, code: true } } }, orderBy: { createdAt: "desc" } });
  return rows.filter((x) => !x.expiresAt || x.expiresAt > new Date());
});
const mySession = async (req) => (await prisma.impersonation.findFirst({ where: { id: uuid.parse(req.params.id), userId: req.actor.id } })) ?? fail(404, "Support view not found");
r.post("/impersonations/:id/start", allow("impersonation.start"), fresh, async (req) => {
  const x = await mySession(req);
  const { support } = await getSettings();
  const done = await prisma.impersonation.updateMany({ where: { id: x.id, status: "APPROVED" }, data: { status: "ACTIVE", startedAt: new Date(), expiresAt: new Date(Date.now() + support.impersonationMinutes * 60_000) } });
  if (!done.count) fail(409, "This support view was already used");
  await audit(req.actor, { action: "impersonation.start", entity: "impersonation", entityId: x.id, schoolId: x.schoolId, reason: x.reason });
  later(notifySchool(x.schoolId, "support_access", { agent: req.actor.name, reason: x.reason }));
});
r.get("/impersonations/:id/view", allow("impersonation.start"), async (req) => {
  const x = await mySession(req);
  if (x.status !== "ACTIVE" || x.expiresAt < new Date()) fail(403, "This support view has ended");
  const screen = z.enum(["home", "profile", "modules", "billing"]).parse(req.query.screen ?? "home");
  await audit(req.actor, { action: `impersonation.screen.${screen}`, entity: "impersonation", entityId: x.id, schoolId: x.schoolId });
  const s = await prisma.school.findUnique({ where: { id: x.schoolId }, include: { ...accessInclude, branches: true, usage: true, invoices: { where: { status: { not: "DRAFT" } }, orderBy: { issuedAt: "desc" }, take: 20, select: { number: true, status: true, total: true, dueAt: true } } } });
  const catalog = await prisma.erpModule.findMany({ orderBy: { sort: "asc" } });
  return { expiresAt: x.expiresAt, school: { name: s.name, code: s.code, status: s.status, address: s.address, city: s.city, state: s.state, phone: s.phone, email: s.email, board: s.board, type: s.type }, branches: s.branches, usage: s.usage, invoices: s.invoices, access: computeAccess(s, catalog) };
});
r.post("/impersonations/:id/end", allow("impersonation.start"), async (req) => {
  const x = await mySession(req);
  await prisma.impersonation.update({ where: { id: x.id }, data: { status: "ENDED", endedAt: new Date() } });
  await audit(req.actor, { action: "impersonation.end", entity: "impersonation", entityId: x.id, schoolId: x.schoolId });
});

module.exports = { routes: r, open };
