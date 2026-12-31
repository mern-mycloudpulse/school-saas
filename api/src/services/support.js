const prisma = require("../config/prisma");
const { getSettings } = require("../lib/settings");
const { localParts, DAY } = require("../lib/util");

const CATEGORIES = ["Technical issue", "Billing and subscription", "Onboarding and data import", "How-to", "Feature request", "Account and access", "Data request", "Security concern"];
const OPEN_STATUSES = ["NEW", "OPEN", "IN_PROGRESS", "WAITING", "ESCALATED", "REOPENED"];

// Targets in days count working days, so Sundays are skipped.
function target(from, { respondHours, respondDays, resolveHours, resolveDays }, kind) {
  const hours = kind === "respond" ? respondHours : resolveHours;
  if (hours) return new Date(from.getTime() + hours * 3_600_000);
  let days = kind === "respond" ? respondDays : resolveDays;
  let date = from;
  while (days > 0) {
    date = new Date(date.getTime() + DAY);
    if (localParts(date).weekday !== 0) days -= 1;
  }
  return date;
}
async function deadlines(priority, from = new Date()) {
  const { support } = await getSettings();
  return { respondBy: target(from, support.sla[priority], "respond"), resolveBy: target(from, support.sla[priority], "resolve") };
}

const WHO = { "Technical issue": "TECHNICAL", "Security concern": "TECHNICAL", "Billing and subscription": "FINANCE" };
/** Picks the school's own agent, or the role for this category, with the fewest open tickets. */
async function route(category, schoolId) {
  const role = WHO[category] ?? "SUPPORT";
  const users = await prisma.platformUser.findMany({
    where: { status: "ACTIVE", roles: { has: role }, OR: [{ scope: "ALL" }, { assignments: { some: { schoolId } } }] },
    select: { id: true, assignments: { where: { schoolId } }, _count: { select: { tickets: { where: { status: { in: OPEN_STATUSES } } } } } },
  });
  users.sort((a, b) => b.assignments.length - a.assignments.length || a._count.tickets - b._count.tickets);
  return users[0]?.id ?? null;
}

module.exports = { CATEGORIES, OPEN_STATUSES, deadlines, route };
