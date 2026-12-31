const prisma = require("../config/prisma");
const { getSettings } = require("../lib/settings");
const { addDays, addMonths, startOfDay, startOfMonth, localParts, daysBetween } = require("../lib/util");
const { computeAccess, accessInclude } = require("./modules");
const { mrrOf, subInclude, balance, OPEN, PAYING } = require("./billing");
const { OPEN_STATUSES } = require("./support");

// One official meaning per number. Dashboard and reports both use these.
const DEFINITIONS = {
  total_schools: ["Total schools", "Schools that are not Archived or Deleted. Test schools are left out of every number."],
  active_schools: ["Active schools", "Schools in Active or Grace Period status with a valid subscription."],
  trial_schools: ["Trial schools", "Schools in an active trial. They are not counted in revenue."],
  new_schools: ["New schools", "Schools whose first paid subscription started in the period."],
  registrations: ["Registrations", "Schools added or self-registered in the period."],
  churned: ["Churned schools", "Schools whose subscription ended in the period and was not renewed."],
  churn_rate: ["Churn rate", "Churned schools divided by active schools at the start of the period."],
  mrr: ["MRR", "Monthly value of active paid subscriptions, without tax. Annual plans are divided by 12."],
  arr: ["ARR", "MRR multiplied by 12."],
  arps: ["Average revenue per school", "MRR divided by the number of paid active schools."],
  collections: ["Collections", "Verified payments received in the period, less refunds."],
  net_revenue: ["Collected without tax", "Payments matched to invoices in the period, without the tax part, less refunds without tax."],
  outstanding: ["Outstanding", "Total of issued invoices past their due date and not fully paid."],
  refunds: ["Refunds", "Money sent back to schools in the period."],
  trial_conversion: ["Trial conversion", "Trials that became paid divided by trials that ended in the period."],
  renewal_rate: ["Renewal rate", "Subscriptions renewed divided by subscriptions that came due in the period."],
  total_users: ["Total users", "Active accounts across all schools: students, parents, teachers and staff. Counts only."],
  active_users: ["Active users", "Users who signed in within the last 30 days."],
  adoption: ["Module adoption", "Schools that used a module in the last 30 days divided by schools that have it."],
  sla: ["SLA compliance", "Tickets answered and resolved within target divided by all tickets in the period."],
  first_response: ["Average first response", "Average time from ticket creation to the first reply."],
  resolution: ["Average resolution", "Average time from ticket creation to resolution."],
  satisfaction: ["Satisfaction", "Average rating given after closure, from 1 to 5."],
  health: ["School health score", "0 to 100, from recent sign-ins, attendance days, payment status and open tickets. Only the platform team sees it."],
};

function range(query) {
  const to = query.to ? addDays(startOfDay(query.to), 1) : addDays(startOfDay(), 1);
  const from = query.from ? startOfDay(query.from) : startOfMonth();
  const length = Math.max(1, daysBetween(from, to));
  return { from, to, prevFrom: addDays(from, -length), prevTo: from };
}
const schoolWhere = (q, scope = {}) => ({ AND: [scope, { isTest: false }, q.plan ? { subscription: { planVersion: { plan: { key: String(q.plan) } } } } : {}, q.state ? { state: String(q.state) } : {}, q.board ? { board: String(q.board) } : {}, q.status ? { status: String(q.status) } : {}] });
const within = (from, to) => ({ gte: from, lt: to });

const loadSchools = (where) => prisma.school.findMany({ where, include: { ...accessInclude, subscription: { include: subInclude }, usage: true } });
const isActive = (s) => ["ACTIVE", "GRACE"].includes(s.status) && PAYING.includes(s.subscription?.status);
const isTrial = (s) => s.status === "TRIAL" && s.subscription?.status === "TRIAL";

function headline(schools) {
  const listed = schools.filter((s) => !["ARCHIVED", "DELETED"].includes(s.status));
  const users = { students: 0, parents: 0, teachers: 0, staff: 0, active: 0 };
  for (const s of listed) for (const k of Object.keys(users)) users[k] += s.usage?.[k === "active" ? "activeUsers" : k] ?? 0;
  const mrr = schools.reduce((n, s) => n + mrrOf(s.subscription), 0);
  return { total: listed.length, active: schools.filter(isActive).length, trial: schools.filter(isTrial).length, users, mrr, arr: mrr * 12, paying: schools.filter((s) => mrrOf(s.subscription) > 0).length };
}

async function money(ids, from, to) {
  const schoolId = { in: ids };
  const [paid, refunded, allocated] = await Promise.all([
    prisma.payment.aggregate({ where: { schoolId, status: "VERIFIED", receivedAt: within(from, to) }, _sum: { amount: true } }),
    prisma.creditNote.findMany({ where: { schoolId, refundStatus: "DONE", refundedAt: within(from, to) }, select: { refundAmount: true, tax: true, amount: true } }),
    prisma.paymentAllocation.findMany({ where: { payment: { schoolId, status: "VERIFIED", receivedAt: within(from, to) } }, select: { amount: true, invoice: { select: { tax: true, total: true, subtotal: true, recurring: true, type: true } } } }),
  ]);
  const refunds = refunded.reduce((n, c) => n + c.refundAmount, 0);
  const refundNet = refunded.reduce((n, c) => n + Math.round(c.refundAmount * (1 - c.tax / (c.amount || 1))), 0);
  const net = allocated.reduce((n, a) => n + Math.round(a.amount * (1 - a.invoice.tax / (a.invoice.total || 1))), 0);
  const oneTime = allocated.reduce((n, a) => n + Math.round(a.amount * (1 - a.invoice.tax / (a.invoice.total || 1)) * (["SETUP", "MANUAL"].includes(a.invoice.type) ? 1 : a.invoice.type === "SUBSCRIPTION" ? 1 - a.invoice.recurring / (a.invoice.subtotal || 1) : 0)), 0);
  return { collections: (paid._sum.amount ?? 0) - refunds, refunds, net: net - refundNet, oneTime };
}
async function outstanding(ids) {
  const rows = await prisma.invoice.findMany({ where: { schoolId: { in: ids }, status: { in: OPEN }, dueAt: { lt: new Date() } }, include: { school: { select: { id: true, name: true } } } });
  return { rows, total: rows.reduce((n, i) => n + balance(i), 0) };
}
const events = (ids, type, from, to) => prisma.subscriptionEvent.findMany({ where: { schoolId: { in: ids }, type: { in: [].concat(type) }, effectiveAt: within(from, to) }, orderBy: { effectiveAt: "asc" } });

/** Active schools at a past moment, from the status history. */
async function activeAt(ids, date) {
  const rows = await prisma.schoolStatusEvent.findMany({ where: { schoolId: { in: ids }, createdAt: { lt: date } }, orderBy: { createdAt: "asc" }, select: { schoolId: true, to: true } });
  const last = new Map(rows.map((x) => [x.schoolId, x.to]));
  return [...last.values()].filter((s) => ["ACTIVE", "GRACE"].includes(s)).length;
}
async function mrrTrend(ids, months, current) {
  const all = await prisma.subscriptionEvent.findMany({ where: { schoolId: { in: ids } }, orderBy: { effectiveAt: "asc" }, select: { schoolId: true, mrrAfter: true, effectiveAt: true } });
  const out = [];
  for (let i = months - 1; i >= 0; i--) {
    const start = startOfMonth(addMonths(addDays(startOfMonth(), 1), -i));
    const end = startOfMonth(addDays(addMonths(addDays(start, 1), 1), 1));
    const last = new Map(all.filter((e) => e.effectiveAt < end).map((e) => [e.schoolId, e.mrrAfter]));
    out.push({ label: monthName(start), value: i === 0 ? current : [...last.values()].reduce((n, v) => n + v, 0) });
  }
  return out;
}
const monthName = (d) => { const p = localParts(d); return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][p.month - 1]} ${String(p.year).slice(2)}`; };
const group = (rows, key) => Object.entries(rows.reduce((o, x) => { const k = key(x) ?? "None"; return { ...o, [k]: (o[k] ?? 0) + 1 }; }, {})).map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);

async function healthScores(schools) {
  const { health } = await getSettings();
  const ids = schools.map((s) => s.id);
  const [tickets, overdue] = await Promise.all([
    prisma.ticket.groupBy({ by: ["schoolId"], where: { schoolId: { in: ids }, status: { in: OPEN_STATUSES } }, _count: true }),
    prisma.invoice.groupBy({ by: ["schoolId"], where: { schoolId: { in: ids }, status: { in: OPEN }, dueAt: { lt: new Date() } }, _count: true }),
  ]);
  return schools.filter((s) => ["TRIAL", "ACTIVE", "GRACE", "SUSPENDED"].includes(s.status)).map((s) => {
    const idle = s.usage?.lastActiveAt ? daysBetween(s.usage.lastActiveAt, new Date()) : null;
    const open = tickets.find((t) => t.schoolId === s.id)?._count ?? 0;
    const parts = {
      login: idle === null ? 0 : Math.max(0, 1 - Math.max(0, idle - 2) / 28),
      attendance: Math.min(1, (s.usage?.attendanceDays ?? 0) / 20),
      payment: overdue.some((o) => o.schoolId === s.id) || s.status === "SUSPENDED" ? 0 : 1,
      ticket: Math.max(0, 1 - open / 5),
    };
    // Without data from the school panel, only payment and tickets can be judged.
    const measured = s.usage?.lastActiveAt ? ["login", "attendance", "payment", "ticket"] : ["payment", "ticket"];
    const weight = measured.reduce((n, k) => n + health[`${k}Weight`], 0) || 1;
    const score = Math.round((measured.reduce((n, k) => n + parts[k] * health[`${k}Weight`], 0) / weight) * 100);
    return { id: s.id, name: s.name, code: s.code, score, level: score >= health.healthyFrom ? "Healthy" : score >= health.watchFrom ? "Watch" : "At risk", openTickets: open, overdue: parts.payment === 0, idleDays: idle, partial: measured.length < 4 };
  }).sort((a, b) => a.score - b.score);
}

module.exports = { DEFINITIONS, range, schoolWhere, within, loadSchools, isActive, isTrial, headline, money, outstanding, events, activeAt, mrrTrend, monthName, group, healthScores, computeAccess };
