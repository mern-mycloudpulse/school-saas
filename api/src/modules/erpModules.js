const prisma = require("../config/prisma");
const { router } = require("../lib/http");
const { fail, z, text, optionalText, reason, uuid } = require("../lib/util");
const { allow, fresh, schoolFor } = require("../lib/auth");
const { audit } = require("../lib/audit");
const { requestApproval } = require("../lib/approvals");
const { computeAccess, accessInclude, checkChange } = require("../services/modules");

const r = router();
const live = { status: { in: ["TRIAL", "ACTIVE", "GRACE"] } };

r.get("/modules", allow("modules.view", "subscriptions.view"), async (req) => {
  const [catalog, schools] = await Promise.all([
    prisma.erpModule.findMany({ orderBy: { sort: "asc" } }),
    prisma.school.findMany({ where: { AND: [req.schoolScope, live, { isTest: false }] }, include: { ...accessInclude, usage: { select: { modulesUsed: true } } } }),
  ]);
  const access = schools.map((s) => ({ on: new Set(computeAccess(s, catalog).modules.filter((m) => m.available).map((m) => m.key)), used: new Set(s.usage?.modulesUsed ?? []) }));
  return catalog.map((m) => ({ ...m, schools: access.filter((a) => a.on.has(m.key)).length, using: access.filter((a) => a.on.has(m.key) && a.used.has(m.key)).length }));
});
r.patch("/modules/:key", allow("modules.catalog"), async (req) => {
  const b = z.object({ name: text(60), description: text(200), needs: z.array(z.string()), reason }).parse(req.body);
  const all = await prisma.erpModule.findMany();
  const m = all.find((x) => x.key === req.params.key) ?? fail(404, "Module not found");
  // A module may not end up needing itself, directly or through others.
  const reaches = (from, seen = new Set()) => from === m.key || (!seen.has(from) && seen.add(from) && (all.find((x) => x.key === from)?.needs ?? []).some((n) => reaches(n, seen)));
  if (b.needs.some((n) => !all.some((x) => x.key === n))) fail(400, "Unknown module");
  if (b.needs.some((n) => reaches(n))) fail(409, "This would make the modules depend on each other in a circle");
  const { reason: why, ...data } = b;
  await prisma.erpModule.update({ where: { key: m.key }, data });
  await audit(req.actor, { action: "modules.edit", entity: "module", entityId: m.key, before: m, after: data, reason: why });
});
r.post("/modules/:key/maintenance", allow("modules.flags", "modules.catalog"), fresh, async (req) => {
  const b = z.object({ on: z.boolean(), notice: optionalText(300), reason }).parse(req.body);
  await prisma.erpModule.update({ where: { key: req.params.key }, data: { maintenance: b.on, notice: b.on ? b.notice : null } });
  await audit(req.actor, { action: "modules.maintenance", entity: "module", entityId: req.params.key, after: { on: b.on, notice: b.notice }, reason: b.reason });
});

r.get("/modules/schools/:id", allow("modules.view"), async (req) => {
  const s = await schoolFor(req, uuid.parse(req.params.id), accessInclude);
  const [catalog, history, usage] = await Promise.all([
    prisma.erpModule.findMany({ orderBy: { sort: "asc" } }),
    prisma.auditLog.findMany({ where: { schoolId: s.id, entity: "module" }, orderBy: { at: "desc" }, take: 30 }),
    prisma.schoolUsage.findUnique({ where: { schoolId: s.id } }),
  ]);
  return { school: { id: s.id, name: s.name, code: s.code, status: s.status }, ...computeAccess(s, catalog), usage, history: history.map((h) => ({ ...h, id: String(h.id) })) };
});
r.post("/modules/schools/:id/override", allow("modules.request", "modules.override"), async (req) => {
  const b = z.object({ moduleKey: text(40), enabled: z.boolean(), endsAt: z.coerce.date().nullish(), reason }).parse(req.body);
  const s = await schoolFor(req, uuid.parse(req.params.id), accessInclude);
  if (b.endsAt && b.endsAt < new Date()) fail(400, "The end date must be in the future");
  const m = await checkChange(s.id, b.moduleKey, b.enabled);
  if (m.available === b.enabled) fail(409, `${m.name} is already ${b.enabled ? "on" : "off"}`);
  // Giving a module the school has not paid for is the Owner's decision.
  return requestApproval(req.actor, { type: "MODULE_OVERRIDE", title: `Turn ${b.enabled ? "on" : "off"} ${m.name} for ${s.name}`, payload: { moduleKey: b.moduleKey, enabled: b.enabled, endsAt: b.endsAt }, reason: b.reason, permission: b.enabled && !s.subscription?.planVersion.modules.includes(b.moduleKey) ? "owner.approve" : "modules.override", schoolId: s.id });
});
r.get("/modules/overrides/all", allow("modules.view"), async (req) =>
  prisma.moduleOverride.findMany({ where: { active: true, school: req.schoolScope }, include: { school: { select: { id: true, name: true, code: true } } }, orderBy: [{ endsAt: { sort: "asc", nulls: "last" } }] }));
r.post("/modules/overrides/:id/end", allow("modules.override"), async (req) => {
  const b = z.object({ reason }).parse(req.body);
  const o = await prisma.moduleOverride.findFirst({ where: { id: uuid.parse(req.params.id), active: true, school: req.schoolScope } });
  if (!o) fail(404, "Exception not found");
  await prisma.moduleOverride.update({ where: { id: o.id }, data: { active: false, endedAt: new Date() } });
  await audit(req.actor, { action: "modules.override_end", entity: "module", entityId: o.moduleKey, schoolId: o.schoolId, before: { enabled: o.enabled }, reason: b.reason });
});

// Bulk change: ask for the preview first, then apply the same request.
r.post("/modules/bulk", allow("modules.catalog"), async (req) => {
  const b = z.object({ schoolIds: z.array(uuid).min(1).max(500), moduleKey: text(40), enabled: z.boolean(), endsAt: z.coerce.date().nullish(), reason, apply: z.boolean().default(false) }).parse(req.body);
  const schools = await prisma.school.findMany({ where: { id: { in: b.schoolIds } }, include: accessInclude });
  const catalog = await prisma.erpModule.findMany();
  const plan = [];
  for (const s of schools) {
    const m = computeAccess(s, catalog).modules.find((x) => x.key === b.moduleKey) ?? fail(404, "Module not found");
    let problem = m.available === b.enabled ? `Already ${b.enabled ? "on" : "off"}` : null;
    if (!problem) problem = await checkChange(s.id, b.moduleKey, b.enabled).then(() => null, (e) => e.message);
    plan.push({ schoolId: s.id, name: s.name, problem });
  }
  const ready = plan.filter((x) => !x.problem);
  if (b.apply) for (const x of ready) await requestApproval(req.actor, { type: "MODULE_OVERRIDE", title: `Bulk change for ${x.name}`, payload: { moduleKey: b.moduleKey, enabled: b.enabled, endsAt: b.endsAt }, reason: b.reason, permission: "owner.approve", schoolId: x.schoolId });
  return { schools: plan, affected: ready.length, applied: b.apply };
});

r.get("/flags", allow("modules.view"), () => prisma.featureFlag.findMany({ orderBy: { createdAt: "desc" } }));
const flagBody = z.object({ name: text(60), description: text(300), enabledAll: z.boolean().default(false), schoolIds: z.array(uuid).max(500).default([]) });
r.post("/flags", allow("modules.flags"), async (req) => {
  const b = flagBody.parse(req.body);
  const key = b.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 40);
  if (await prisma.featureFlag.count({ where: { key } })) fail(409, "This feature already exists");
  await prisma.featureFlag.create({ data: { key, ...b } });
  await audit(req.actor, { action: "flags.create", entity: "flag", entityId: key, after: b });
});
r.put("/flags/:key", allow("modules.flags"), async (req) => {
  const b = flagBody.parse(req.body);
  const before = (await prisma.featureFlag.findUnique({ where: { key: req.params.key } })) ?? fail(404, "Feature not found");
  await prisma.featureFlag.update({ where: { key: before.key }, data: b });
  await audit(req.actor, { action: "flags.edit", entity: "flag", entityId: before.key, before, after: b });
});

module.exports = { routes: r };
