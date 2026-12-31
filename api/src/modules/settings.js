const prisma = require("../config/prisma");
const env = require("../config/env");
const razorpay = require("../services/razorpay");
const { router, sendCsv } = require("../lib/http");
const { fail, z, text, optionalText, reason, uuid, paging, contains, startOfDay, addDays } = require("../lib/util");
const { allow, fresh } = require("../lib/auth");
const { audit } = require("../lib/audit");
const { getSettings, clearSettings } = require("../lib/settings");
const { requestApproval, onApproved } = require("../lib/approvals");
const { transport, notifySchool, later } = require("../lib/mail");
const { CRITICAL_SETTINGS, SETTING_PERMISSION } = require("../data/defaults");

const r = router();
const int = (min, max) => z.coerce.number().int().min(min).max(max);
const str = (max) => z.string().trim().max(max).default("");
const hours = { respondHours: int(1, 720).optional(), respondDays: int(1, 60).optional(), resolveHours: int(1, 720).optional(), resolveDays: int(1, 120).optional() };
const sla = z.object(hours).refine((v) => (v.respondHours || v.respondDays) && (v.resolveHours || v.resolveDays), "Every priority needs a response and a resolution time");
const days = z.array(int(1, 90)).max(10).transform((v) => [...new Set(v)].sort((a, b) => b - a));
const SHAPES = {
  branding: z.object({ platformName: text(60), tagline: str(120), primaryColor: z.string().regex(/^#[0-9a-f]{6}$/i, "Choose a colour"), emailFooter: str(300), defaultDomain: str(100) }),
  general: z.object({ timeZone: z.literal("Asia/Kolkata", { error: "The time zone cannot be changed after launch" }), currency: z.literal("INR", { error: "The currency cannot be changed after launch" }), dateFormat: str(30), languages: z.array(z.string().max(5)).min(1), financialYearStart: int(1, 12) }),
  tax: z.object({ legalName: str(150), address: str(300), taxNumber: str(20), taxLabel: text(20), rates: z.array(z.object({ rate: z.coerce.number().min(0).max(50), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })).min(1) }),
  billing: z.object({ invoicePrefix: z.string().regex(/^[A-Z]{2,5}$/, "Use 2 to 5 capital letters"), creditPrefix: z.string().regex(/^[A-Z]{2,5}$/, "Use 2 to 5 capital letters"), paymentTermDays: int(0, 90), graceDays: int(0, 60), renewalInvoiceDays: int(1, 60), renewalReminders: days, overdueReminders: days, autoSuspend: z.boolean(), refundLimit: int(0, 100_000_000), discountLimit: int(0, 100), reconcileDays: int(1, 60), bankDetails: str(500) }).refine((v) => v.invoicePrefix !== v.creditPrefix, "Invoices and credit notes need different prefixes"),
  subscriptions: z.object({ trialDays: int(1, 90), maxTrialExtensionDays: int(0, 90), conversionDays: int(0, 60), usageWarning: int(50, 99), overagePercent: int(0, 50) }),
  security: z.object({ minPassword: int(10, 64), maxFailedLogins: int(3, 10), idleMinutes: int(5, 240), sessionHours: int(1, 24), codeMinutes: int(3, 30), reauthMinutes: int(1, 60), inviteHours: int(1, 168), ipAllowList: z.array(z.union([z.ipv4(), z.ipv6()])).max(50) }),
  support: z.object({ impersonationMinutes: int(5, 120), autoCloseDays: int(1, 60), reopenDays: int(1, 60), waitReminders: days.transform((v) => v.reverse()), attachmentMb: int(1, 20), sla: z.object({ P1: sla, P2: sla, P3: sla, P4: sla }) }),
  notifications: z.object({ quietFrom: int(0, 23), quietTo: int(0, 23), maxRetries: int(1, 10), alertEscalationHours: int(1, 168) }),
  retention: z.object({ exportDays: int(7, 365), retentionDays: int(30, 3650), moduleExportDays: int(1, 365), auditActiveMonths: int(6, 120), backupNote: str(500) }),
  maintenance: z.object({ enabled: z.boolean(), mode: z.enum(["READ_ONLY", "DOWNTIME"]), message: str(300) }),
  health: z.object({ loginWeight: int(0, 100), attendanceWeight: int(0, 100), paymentWeight: int(0, 100), ticketWeight: int(0, 100), healthyFrom: int(1, 100), watchFrom: int(0, 99) })
    .refine((v) => v.loginWeight + v.attendanceWeight + v.paymentWeight + v.ticketWeight === 100, "The weights must add up to 100").refine((v) => v.healthyFrom > v.watchFrom, "Healthy must start above Watch"),
};
const canSee = (req, key) => req.actor.can("settings.view") || req.actor.can(SETTING_PERMISSION[key]);

async function save(key, value, why, actor) {
  const old = await prisma.setting.findUnique({ where: { key } });
  const version = (old?.version ?? 0) + 1;
  await prisma.$transaction([
    prisma.setting.upsert({ where: { key }, create: { key, value, version }, update: { value, version } }),
    prisma.settingVersion.create({ data: { key, version, value, reason: why, by: actor.name } }),
    audit(actor, { action: `settings.${key}`, entity: "setting", entityId: key, before: old?.value, after: value, reason: why }),
  ]);
  clearSettings();
}
onApproved("SETTING", ({ payload, approver, reason: why }) => save(payload.key, payload.value, why, approver));

r.get("/settings", async (req) => {
  const all = await getSettings();
  const versions = Object.fromEntries((await prisma.setting.findMany({ select: { key: true, version: true, updatedAt: true } })).map((v) => [v.key, v]));
  return Object.fromEntries(Object.entries(all).filter(([k]) => canSee(req, k)).map(([k, value]) => [k, { value, critical: CRITICAL_SETTINGS.includes(k), canEdit: req.actor.can(SETTING_PERMISSION[k]), version: versions[k]?.version, updatedAt: versions[k]?.updatedAt }]));
});
const change = async (req, key, value, why) => {
  if (!SHAPES[key]) fail(404, "Setting not found");
  if (!req.actor.can(SETTING_PERMISSION[key])) fail(403, "You cannot change this setting");
  const parsed = SHAPES[key].parse(value);
  if (key === "security" && parsed.ipAllowList.length && !parsed.ipAllowList.includes(req.ip)) fail(400, `Add your own address (${req.ip}) to the list first, or you will be locked out`);
  if (!CRITICAL_SETTINGS.includes(key)) {
    await save(key, parsed, why, req.actor);
    return { approved: true };
  }
  return requestApproval(req.actor, { type: "SETTING", title: `Change ${key} settings`, payload: { key, value: parsed }, reason: why, permission: "owner.approve", strict: true });
};
r.put("/settings/:key", fresh, async (req) => {
  const b = z.object({ value: z.record(z.string(), z.any()), reason }).parse(req.body);
  return change(req, req.params.key, b.value, b.reason);
});
r.get("/settings/:key/history", async (req) => {
  if (!canSee(req, req.params.key)) fail(403, "You do not have access to this");
  return prisma.settingVersion.findMany({ where: { key: req.params.key }, orderBy: { version: "desc" }, take: 50 });
});
r.post("/settings/:key/rollback", fresh, async (req) => {
  const b = z.object({ version: z.coerce.number().int(), reason }).parse(req.body);
  const v = (await prisma.settingVersion.findUnique({ where: { key_version: { key: req.params.key, version: b.version } } })) ?? fail(404, "Version not found");
  return change(req, req.params.key, v.value, `Back to version ${b.version}: ${b.reason}`);
});

// Integrations. Keys live only in .env.local on the server and are never sent to the browser.
const mask = (v) => (v ? `${v.slice(0, 4)}••••${v.slice(-2)}` : null);
const CONFIGURED = {
  email: () => ({ ready: env.hasSmtp, account: env.SMTP_USER ? env.SMTP_USER.replace(/^(..).*(@.*)$/, "$1•••$2") : null }),
  razorpay: () => ({ ready: env.hasRazorpay, account: mask(env.RAZORPAY_KEY_ID), mode: env.RAZORPAY_KEY_ID.startsWith("rzp_live") ? "Live mode" : env.hasRazorpay ? "Test mode" : null }),
  storage: () => ({ ready: true, account: "Server folder: apps/api/uploads" }),
};
r.get("/integrations", allow("settings.integrations", "settings.tax", "settings.view"), async () => (await prisma.integration.findMany()).map((i) => ({ ...i, ...(CONFIGURED[i.key]?.() ?? { ready: false }), supported: Boolean(CONFIGURED[i.key]) })));
r.post("/integrations/:key/test", allow("settings.integrations", "settings.tax"), async (req) => {
  const { key } = req.params;
  if (!CONFIGURED[key]) fail(409, "No provider has been chosen for this yet");
  let error = null;
  try {
    if (key === "email") { if (!transport) throw new Error("Gmail details are missing in .env.local"); await transport.verify(); }
    if (key === "razorpay") await razorpay.test();
    if (key === "storage") await require("node:fs/promises").access(require("node:path").resolve(__dirname, "../../uploads"), 2);
  } catch (e) { error = e.message.slice(0, 200); }
  await prisma.integration.update({ where: { key }, data: { lastTestAt: new Date(), lastTestOk: !error, lastError: error, ...(error ? {} : { enabled: true }) } });
  await audit(req.actor, { action: "integrations.test", entity: "integration", entityId: key, result: error ? "FAILURE" : "SUCCESS", after: { error } });
  return { ok: !error, error };
});

// Legal documents.
r.get("/legal", async () => {
  const [docs, schools] = await Promise.all([prisma.legalDocument.findMany({ orderBy: [{ type: "asc" }, { version: "desc" }], include: { _count: { select: { acceptances: true } } } }), prisma.school.count({ where: { status: { in: ["TRIAL", "ACTIVE", "GRACE", "SUSPENDED"] }, isTest: false } })]);
  return { docs, schools };
});
onApproved("LEGAL", async ({ payload, approver, reason: why }) => {
  const last = await prisma.legalDocument.findFirst({ where: { type: payload.type }, orderBy: { version: "desc" } });
  const d = await prisma.legalDocument.create({ data: { ...payload, effectiveAt: new Date(payload.effectiveAt), version: (last?.version ?? 0) + 1, publishedBy: approver.name } });
  await audit(approver, { action: "legal.publish", entity: "legal", entityId: d.id, after: { type: d.type, version: d.version, title: d.title }, reason: why });
  for (const s of await prisma.school.findMany({ where: { status: { in: ["TRIAL", "ACTIVE", "GRACE", "SUSPENDED"] }, isTest: false }, select: { id: true } })) later(notifySchool(s.id, "school_status", { title: `New version: ${d.title}`, message: `${d.title} (version ${d.version}) applies from ${d.effectiveAt.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })}. You will be asked to accept it when you next sign in.` }));
});
r.post("/legal", allow("settings.legal"), fresh, async (req) => {
  const { reason: why, ...b } = z.object({ type: z.enum(["TERMS", "PRIVACY", "DPA", "CONSENT"]), title: text(150), body: text(100_000), effectiveAt: z.coerce.date(), reason }).parse(req.body);
  return requestApproval(req.actor, { type: "LEGAL", title: `Publish "${b.title}"`, payload: b, reason: why, permission: "owner.approve", strict: true });
});

// Backups are made by Supabase. This keeps the request, approval and record of each restore.
onApproved("RESTORE", async ({ payload, actor, reason: why }) => prisma.restoreRequest.create({ data: { target: payload.target, reason: why, requestedBy: actor.name } }));
r.get("/restores", allow("settings.backup", "settings.view"), () => prisma.restoreRequest.findMany({ orderBy: { createdAt: "desc" } }));
r.post("/restores", allow("settings.backup"), fresh, async (req) => {
  const b = z.object({ target: text(200), reason }).parse(req.body);
  return requestApproval(req.actor, { type: "RESTORE", title: `Restore backup: ${b.target}`, payload: { target: b.target }, reason: b.reason, permission: "owner.approve", strict: true });
});
r.post("/restores/:id/step", allow("settings.backup"), async (req) => {
  const x = (await prisma.restoreRequest.findUnique({ where: { id: uuid.parse(req.params.id) } })) ?? fail(404, "Request not found");
  const steps = ["APPROVED", "RESTORED", "VERIFIED", "SWITCHED"];
  const status = steps[steps.indexOf(x.status) + 1] ?? fail(409, "This restore is finished");
  await prisma.restoreRequest.update({ where: { id: x.id }, data: { status } });
  await audit(req.actor, { action: "backup.restore_step", entity: "restore", entityId: x.id, before: { status: x.status }, after: { status } });
});

// Audit log: search and export only. The database itself refuses changes.
r.get("/audit", allow("audit.view"), async (req, res) => {
  const { q, action, entity, schoolId, userId, result, from, to } = req.query;
  const where = {
    ...(q ? { OR: [{ userName: contains(q) }, { action: contains(q) }, { reason: contains(q) }, { entityId: contains(q) }] } : {}), ...(action ? { action: { startsWith: String(action) } } : {}), ...(entity ? { entity: String(entity) } : {}),
    ...(schoolId ? { schoolId: uuid.parse(schoolId) } : {}), ...(userId ? { userId: uuid.parse(userId) } : {}), ...(result ? { result: String(result) } : {}),
    ...(from || to ? { at: { ...(from ? { gte: startOfDay(from) } : {}), ...(to ? { lt: addDays(startOfDay(to), 1) } : {}) } } : {}),
  };
  if (req.query.format === "csv") return sendCsv(req, res, "audit-log", (await prisma.auditLog.findMany({ where, orderBy: { id: "desc" }, take: 50_000 })).map((a) => ({ When: a.at, Who: a.userName, Roles: a.roles.join(" "), Action: a.action, Item: a.entity, "Item ID": a.entityId, Result: a.result, Reason: a.reason, IP: a.ip, Before: a.before && JSON.stringify(a.before), After: a.after && JSON.stringify(a.after) })));
  const p = paging(req.query);
  const [rows, total] = await Promise.all([prisma.auditLog.findMany({ where, orderBy: { id: "desc" }, skip: p.skip, take: p.take }), prisma.auditLog.count({ where })]);
  const schools = await prisma.school.findMany({ where: { id: { in: rows.map((x) => x.schoolId).filter(Boolean) } }, select: { id: true, name: true } });
  return { rows: rows.map((a) => ({ ...a, id: String(a.id), school: schools.find((s) => s.id === a.schoolId)?.name })), total };
});
r.get("/exports", allow("audit.view", "reports.export"), async (req) => {
  const p = paging(req.query);
  const where = req.actor.can("audit.view") ? {} : { userId: req.actor.id };
  const [rows, total] = await Promise.all([prisma.exportLog.findMany({ where, orderBy: { at: "desc" }, skip: p.skip, take: p.take }), prisma.exportLog.count({ where })]);
  return { rows, total };
});

module.exports = { routes: r };
