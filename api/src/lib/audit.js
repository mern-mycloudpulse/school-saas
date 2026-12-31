const prisma = require("../config/prisma");

const HIDDEN = /password|token|hash|secret|storedName/i;
function clean(value) {
  if (value === undefined || value === null) return undefined;
  return JSON.parse(JSON.stringify(value, (key, v) => (HIDDEN.test(key) ? undefined : typeof v === "bigint" ? String(v) : v)));
}

// `actor` is req.actor for people, or SYSTEM for scheduled jobs.
const SYSTEM = { id: null, name: "System", roles: [] };

function audit(actor, entry, db = prisma) {
  const a = actor ?? SYSTEM;
  return db.auditLog.create({
    data: {
      userId: a.id ?? null, userName: a.name, roles: a.roles ?? [], ip: a.ip, device: a.device,
      action: entry.action, entity: entry.entity, entityId: entry.entityId ? String(entry.entityId) : null,
      schoolId: entry.schoolId ?? null, before: clean(entry.before), after: clean(entry.after),
      reason: entry.reason ?? null, result: entry.result ?? "SUCCESS",
    },
  });
}

module.exports = { audit, SYSTEM };
