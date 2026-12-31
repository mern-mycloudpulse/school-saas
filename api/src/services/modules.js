const prisma = require("../config/prisma");
const { audit } = require("../lib/audit");
const { fail } = require("../lib/util");
const { onApproved } = require("../lib/approvals");
const { notifySchool, later } = require("../lib/mail");

const LIMITS = ["students", "staff", "branches", "storageGb", "smsCredits"];
const accessInclude = {
  overrides: { where: { active: true } },
  subscription: { include: { planVersion: { include: { plan: true } }, addOns: { where: { status: "ACTIVE" }, include: { addOn: true } } } },
};

/**
 * Works out what a school can use: plan, then add-ons, then exceptions, then platform switches.
 * A module also needs every module it depends on.
 */
function computeAccess(school, catalog) {
  const sub = school.subscription;
  const live = sub && !["PENDING", "CANCELLED"].includes(sub.status);
  const result = new Map();
  for (const m of catalog) {
    let on = m.group === "CORE";
    let source = on ? "Core module" : "Not in plan";
    if (live && sub.planVersion.modules.includes(m.key) && !on) [on, source] = [true, `Plan: ${sub.planVersion.plan.name}`];
    const addOn = live && sub.addOns.find((a) => a.addOn.moduleKey === m.key);
    if (addOn && !on) [on, source] = [true, `Add-on: ${addOn.addOn.name}`];
    const override = school.overrides.find((o) => o.moduleKey === m.key);
    if (override && m.group !== "CORE") [on, source] = [override.enabled, override.enabled ? "Exception: turned on" : "Exception: turned off"];
    if (m.maintenance) [on, source] = [false, "Under maintenance"];
    result.set(m.key, { key: m.key, name: m.name, group: m.group, needs: m.needs, available: on, source, override: override ?? null, notice: m.notice });
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const m of result.values()) {
      const missing = m.available && m.needs.find((n) => !result.get(n)?.available);
      if (missing) {
        m.available = false;
        m.source = `Needs ${result.get(missing).name}`;
        changed = true;
      }
    }
  }
  const limits = {};
  for (const key of LIMITS) limits[key] = live ? sub.planVersion[key] + sub.addOns.filter((a) => a.addOn.limitKey === key).reduce((n, a) => n + a.addOn.limitQty * a.quantity, 0) : 0;
  const readOnly = ["SUSPENDED", "CANCELLED"].includes(school.status) || (school.status === "TRIAL" && sub?.status === "EXPIRED");
  return { modules: [...result.values()], limits, readOnly };
}

async function schoolAccess(schoolId) {
  const [school, catalog] = await Promise.all([
    prisma.school.findUnique({ where: { id: schoolId }, include: accessInclude }),
    prisma.erpModule.findMany({ orderBy: { sort: "asc" } }),
  ]);
  return computeAccess(school, catalog);
}

/** Refuses changes that would break the dependency rules. */
async function checkChange(schoolId, moduleKey, enabled) {
  const { modules } = await schoolAccess(schoolId);
  const target = modules.find((m) => m.key === moduleKey);
  if (!target) fail(404, "Module not found");
  if (target.group === "CORE") fail(409, `${target.name} is a core module and is always on`);
  if (enabled) {
    const missing = target.needs.map((n) => modules.find((m) => m.key === n)).filter((m) => !m.available);
    if (missing.length) fail(409, `Turn on ${missing.map((m) => m.name).join(", ")} first`);
  } else {
    const using = modules.filter((m) => m.available && m.needs.includes(moduleKey));
    if (using.length) fail(409, `These modules need ${target.name}: ${using.map((m) => m.name).join(", ")}`);
  }
  return target;
}

onApproved("MODULE_OVERRIDE", async ({ schoolId, payload, approver, reason }) => {
  const target = await checkChange(schoolId, payload.moduleKey, payload.enabled);
  await prisma.$transaction([
    prisma.moduleOverride.updateMany({ where: { schoolId, moduleKey: payload.moduleKey, active: true }, data: { active: false, endedAt: new Date() } }),
    prisma.moduleOverride.create({ data: { schoolId, moduleKey: payload.moduleKey, enabled: payload.enabled, reason, endsAt: payload.endsAt ? new Date(payload.endsAt) : null, approvedBy: approver.name } }),
    audit(approver, { action: "modules.override", entity: "module", entityId: payload.moduleKey, schoolId, before: { available: target.available, source: target.source }, after: { enabled: payload.enabled, endsAt: payload.endsAt }, reason }),
  ]);
  later(notifySchool(schoolId, "module_change", { title: `${target.name} ${payload.enabled ? "turned on" : "turned off"}`, message: `${target.name} is now ${payload.enabled ? "available" : "off"} for your school.${payload.enabled ? "" : " Its data is kept."}` }));
});

module.exports = { computeAccess, accessInclude, schoolAccess, checkChange, LIMITS };
