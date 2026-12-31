const prisma = require("../config/prisma");
const { router } = require("../lib/http");
const { fail, z, reason, startOfDay, showDate } = require("../lib/util");
const { allow, fresh } = require("../lib/auth");
const { audit } = require("../lib/audit");
const { requestApproval, onApproved } = require("../lib/approvals");
const { BOARDS, STATES, CLASSES, MONTHS, WHEN, LATE } = require("../data/rules");
const { isBoard, checkScope, parseRules, describe, changesBetween, latest, newestFirst } = require("../services/rules");

const r = router();
const nameOf = (scope) => (isBoard(scope) ? `${scope} rules` : `age limits for ${scope}`);
const waiting = (scope) => prisma.approval.findFirst({ where: { type: { in: ["RULES", "RULES_CANCEL"] }, status: "PENDING", payload: { path: ["scope"], equals: scope } }, select: { id: true, title: true, requestedBy: true, reason: true, createdAt: true } });
const show = (v) => v && { ...v, summary: describe(v.scope, v.rules), unchecked: v.rules.sources.filter((s) => !s.checked).map((s) => s.covers) };

onApproved("RULES", async ({ payload, actor, approver, reason: why }) => {
  const { scope, rules, baseVersion } = payload;
  const base = await latest(scope);
  if ((base?.version ?? 0) !== baseVersion) fail(409, "These rules changed after this was asked for. Reject it and ask for a new change.");
  const last = await prisma.ruleVersion.aggregate({ where: { scope }, _max: { version: true } });
  // Approved after its start date: it starts today, so days that have passed keep the old rules.
  const effectiveFrom = new Date(Math.max(new Date(payload.effectiveFrom), startOfDay()));
  const row = await prisma.ruleVersion.create({ data: { scope, rules, effectiveFrom, version: (last._max.version ?? 0) + 1, reason: why, changedBy: actor.name, approvedBy: approver.name } });
  await audit(approver, { action: "rules.publish", entity: "rules", entityId: scope, before: base && { version: base.version, rules: base.rules }, after: { version: row.version, effectiveFrom, rules }, reason: why });
  return { version: row.version, effectiveFrom };
});
onApproved("RULES_CANCEL", async ({ payload, approver, reason: why }) => {
  const done = await prisma.ruleVersion.updateMany({ where: { scope: payload.scope, version: payload.version, cancelledAt: null, effectiveFrom: { gt: new Date() } }, data: { cancelledAt: new Date(), cancelledBy: approver.name } });
  if (!done.count) fail(409, "This version has already started or was cancelled");
  await audit(approver, { action: "rules.cancel", entity: "rules", entityId: payload.scope, after: { version: payload.version }, reason: why });
});

r.get("/rules", allow("rules.view"), async () => {
  const [rows, schools] = await Promise.all([
    prisma.ruleVersion.findMany({ where: { cancelledAt: null, scope: { in: STATES } }, orderBy: newestFirst }),
    prisma.school.groupBy({ by: ["state"], where: { board: { in: BOARDS }, isTest: false, status: { notIn: ["CANCELLED", "ARCHIVED", "DELETED"] } }, _count: true }),
  ]);
  const now = new Date();
  return STATES.map((state) => {
    const mine = rows.filter((x) => x.scope === state);
    return { state, current: show(mine.find((x) => x.effectiveFrom <= now)) ?? null, next: show(mine.find((x) => x.effectiveFrom > now)) ?? null, schools: schools.find((s) => s.state === state)?._count ?? 0 };
  });
});
r.get("/rules/:scope", allow("rules.view"), async (req) => {
  const scope = checkScope(req.params.scope);
  const [rows, pending] = await Promise.all([prisma.ruleVersion.findMany({ where: { scope }, orderBy: { version: "desc" } }), waiting(scope)]);
  const live = rows.filter((x) => !x.cancelledAt);
  const now = new Date();
  const current = [...live].filter((x) => x.effectiveFrom <= now).sort((a, b) => b.effectiveFrom - a.effectiveFrom || b.version - a.version)[0];
  return {
    scope, current: show(current) ?? null, versions: rows.map((x) => ({ ...show(x), state: x.cancelledAt ? "CANCELLED" : x === current ? "ACTIVE" : x.effectiveFrom > now ? "SCHEDULED" : "ENDED" })),
    latest: live[0]?.version ?? 0, earliest: new Date(Math.max(startOfDay(), live[0]?.effectiveFrom ?? 0)), pending,
    options: { classes: CLASSES, months: MONTHS, when: WHEN, late: LATE },
  };
});

r.put("/rules/:scope", allow("rules.edit"), fresh, async (req) => {
  const scope = checkScope(req.params.scope);
  const b = z.object({ rules: z.record(z.string(), z.any()), baseVersion: z.coerce.number().int().min(0), effectiveFrom: z.coerce.date(), reason }).parse(req.body);
  const rules = parseRules(scope, b.rules);
  const base = await latest(scope);
  if ((base?.version ?? 0) !== b.baseVersion) fail(409, "Someone changed these rules while you were editing. Open the page again to see the new ones.");
  if (await waiting(scope)) fail(409, "A change to these rules is already waiting for approval");
  const effectiveFrom = startOfDay(b.effectiveFrom);
  if (effectiveFrom < startOfDay()) fail(400, "Rules cannot start in the past");
  if (base && effectiveFrom < base.effectiveFrom) fail(400, `The last version starts on ${showDate(base.effectiveFrom)}. Choose that date or a later one.`);
  const changes = changesBetween(scope, base?.rules, rules);
  if (!changes.length) fail(400, "Nothing was changed");
  return requestApproval(req.actor, { type: "RULES", title: `Change ${nameOf(scope)} from ${showDate(effectiveFrom)}`, payload: { scope, whatChanges: changes.join("\n\n"), effectiveFrom, baseVersion: b.baseVersion, rules }, reason: b.reason, permission: "owner.approve" });
});
r.post("/rules/:scope/cancel", allow("rules.edit"), fresh, async (req) => {
  const scope = checkScope(req.params.scope);
  const b = z.object({ version: z.coerce.number().int(), reason }).parse(req.body);
  const last = await latest(scope);
  if (last?.version !== b.version || last.effectiveFrom <= new Date()) fail(409, "Only the newest version can be cancelled, and only before it starts");
  if (await waiting(scope)) fail(409, "A change to these rules is already waiting for approval");
  return requestApproval(req.actor, { type: "RULES_CANCEL", title: `Cancel version ${b.version} of ${nameOf(scope)}`, payload: { scope, version: b.version }, reason: b.reason, permission: "owner.approve" });
});

module.exports = { routes: r };
