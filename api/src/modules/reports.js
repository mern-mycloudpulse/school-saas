const prisma = require("../config/prisma");
const env = require("../config/env");
const M = require("../services/metrics");
const { router, sendCsv } = require("../lib/http");
const { fail, z, uuid, addDays, startOfDay, daysBetween } = require("../lib/util");
const { allow } = require("../lib/auth");
const { audit } = require("../lib/audit");
const { getSettings } = require("../lib/settings");
const { OPEN_STATUSES } = require("../services/support");
const { mrrOf, balance, MONTHS } = require("../services/billing");

const r = router();
const kpi = (key, value, type = "number", previous) => ({ key, label: M.DEFINITIONS[key][0], definition: M.DEFINITIONS[key][1], value, type, previous });
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
const avg = (list) => (list.length ? list.reduce((n, x) => n + x, 0) / list.length : null);
const hoursBetween = (a, b) => (b - a) / 3_600_000;

const REPORTS = {
  growth: {
    title: "School growth", permission: "reports.growth",
    async run({ schools, ids, from, to, prevFrom, prevTo }) {
      const [starts, prevStarts, churn, prevChurn, base, reg, prevReg] = await Promise.all([
        M.events(ids, ["STARTED", "CONVERTED"], from, to), M.events(ids, ["STARTED", "CONVERTED"], prevFrom, prevTo), M.events(ids, ["EXPIRED", "CANCELLED"], from, to), M.events(ids, ["EXPIRED", "CANCELLED"], prevFrom, prevTo),
        M.activeAt(ids, from), schools.filter((s) => s.createdAt >= from && s.createdAt < to), schools.filter((s) => s.createdAt >= prevFrom && s.createdAt < prevTo),
      ]);
      const lost = new Set(churn.filter((e) => e.mrrBefore > 0).map((e) => e.schoolId)).size;
      const h = M.headline(schools);
      const live = await prisma.schoolStatusEvent.findMany({ where: { schoolId: { in: ids }, to: { in: ["TRIAL", "ACTIVE"] }, createdAt: M.within(from, to) }, orderBy: { createdAt: "asc" } });
      const first = new Map();
      for (const e of live) if (!first.has(e.schoolId)) first.set(e.schoolId, e.createdAt);
      const golive = avg([...first].map(([id, at]) => daysBetween(schools.find((s) => s.id === id).createdAt, at)));
      return {
        kpis: [kpi("total_schools", h.total), kpi("active_schools", h.active), kpi("registrations", reg.length, "number", prevReg.length), kpi("new_schools", new Set(starts.map((e) => e.schoolId)).size, "number", new Set(prevStarts.map((e) => e.schoolId)).size), kpi("churned", lost, "number", new Set(prevChurn.filter((e) => e.mrrBefore > 0).map((e) => e.schoolId)).size), kpi("churn_rate", pct(lost, base), "percent")],
        charts: [{ title: "Schools by status", data: M.group(schools.filter((s) => s.status !== "DELETED"), (s) => s.status) }, { title: "Schools by state", data: M.group(schools, (s) => s.state) }, { title: "Schools by board", data: M.group(schools, (s) => s.board) }],
        note: golive === null ? null : `Schools that went live in this period took ${Math.round(golive)} day(s) on average.`,
        table: { columns: ["School", "Code", "State", "Board", "Status", "Registered"], rows: schools.filter((s) => s.status !== "DELETED").map((s) => [s.name, s.code, s.state, s.board, s.status, s.createdAt]), links: schools.filter((s) => s.status !== "DELETED").map((s) => `/schools/${s.id}`) },
      };
    },
  },
  revenue: {
    title: "Revenue", permission: "reports.revenue",
    async run({ schools, ids, from, to, prevFrom, prevTo }) {
      const h = M.headline(schools);
      const [now, prev, due, trend] = await Promise.all([M.money(ids, from, to), M.money(ids, prevFrom, prevTo), M.outstanding(ids), M.mrrTrend(ids, 12, h.mrr)]);
      const byPlan = {};
      let addOns = 0;
      for (const s of schools) {
        const total = mrrOf(s.subscription);
        if (!total) continue;
        const extra = s.subscription.addOns.filter((a) => a.status === "ACTIVE").reduce((n, a) => n + a.addOn.monthly * a.quantity, 0);
        const plan = s.subscription.planVersion;
        const base = { MONTHLY: plan.monthly, QUARTERLY: plan.quarterly, ANNUAL: plan.annual }[s.subscription.cycle] / MONTHS[s.subscription.cycle];
        const share = Math.round((total * extra) / (base + extra || 1));
        addOns += share;
        byPlan[plan.plan.name] = (byPlan[plan.plan.name] ?? 0) + total - share;
      }
      const age = [["0 to 7 days", 0, 7], ["8 to 30 days", 8, 30], ["31 to 60 days", 31, 60], ["Over 60 days", 61, 9999]].map(([label, a, b]) => ({ label, value: due.rows.filter((i) => { const d = Math.floor((Date.now() - i.dueAt) / 86_400_000); return d >= a && d <= b; }).reduce((n, i) => n + balance(i), 0) }));
      return {
        kpis: [kpi("mrr", h.mrr, "money"), kpi("arr", h.arr, "money"), kpi("arps", h.paying ? Math.round(h.mrr / h.paying) : 0, "money"), kpi("collections", now.collections, "money", prev.collections), kpi("net_revenue", now.net, "money", prev.net), kpi("refunds", now.refunds, "money", prev.refunds), kpi("outstanding", due.total, "money")],
        charts: [{ title: "MRR, last 12 months", kind: "line", type: "money", data: trend }, { title: "MRR by plan and add-ons", type: "money", data: [...Object.entries(byPlan).map(([label, value]) => ({ label, value })), ...(addOns ? [{ label: "Add-ons", value: addOns }] : [])] }, { title: "Outstanding by age", type: "money", data: age }],
        note: now.oneTime ? `One-time fees collected in this period: ₹${(now.oneTime / 100).toLocaleString("en-IN")}. They are not part of MRR.` : null,
        table: { title: "Overdue invoices", columns: ["School", "Invoice", "Due", "Balance (₹)"], rows: due.rows.map((i) => [i.school.name, i.number, i.dueAt, balance(i) / 100]), links: due.rows.map((i) => `/billing/invoices/${i.id}`) },
      };
    },
  },
  subscriptions: {
    title: "Subscriptions and renewals", permission: "reports.growth",
    async run({ schools, ids, from, to, prevFrom, prevTo }) {
      const get = async (a, b) => {
        const all = await M.events(ids, ["CONVERTED", "TRIAL_ENDED", "RENEWED", "EXPIRED", "UPGRADED", "DOWNGRADED", "CANCELLED", "ADDON"], a, b);
        const n = (t) => new Set(all.filter((e) => e.type === t).map((e) => e.schoolId)).size;
        const converted = new Set(all.filter((e) => e.type === "CONVERTED").map((e) => e.schoolId));
        const ended = new Set([...converted, ...all.filter((e) => e.type === "TRIAL_ENDED").map((e) => e.schoolId)]);
        const lost = new Set(all.filter((e) => ["EXPIRED", "CANCELLED"].includes(e.type) && e.mrrBefore > 0).map((e) => e.schoolId)).size;
        return { conversion: pct(converted.size, ended.size), renewal: pct(n("RENEWED"), n("RENEWED") + lost), counts: [["Renewed", n("RENEWED")], ["Upgraded", n("UPGRADED")], ["Downgraded", n("DOWNGRADED")], ["Add-on bought", n("ADDON")], ["Ended", lost]].map(([label, value]) => ({ label, value })) };
      };
      const [now, prev] = await Promise.all([get(from, to), get(prevFrom, prevTo)]);
      const due = schools.filter((s) => ["ACTIVE", "DUE"].includes(s.subscription?.status) && s.subscription.periodEnd < addDays(new Date(), 30)).sort((a, b) => a.subscription.periodEnd - b.subscription.periodEnd);
      return {
        kpis: [kpi("trial_schools", schools.filter(M.isTrial).length), kpi("trial_conversion", now.conversion, "percent", prev.conversion), kpi("renewal_rate", now.renewal, "percent", prev.renewal)],
        charts: [{ title: "Changes in this period", data: now.counts }, { title: "Schools by plan", data: M.group(schools.filter((s) => M.isActive(s) || M.isTrial(s)), (s) => s.subscription.planVersion.plan.name) }],
        table: { title: "Renewals due in 30 days", columns: ["School", "Plan", "Cycle", "Renews on"], rows: due.map((s) => [s.name, s.subscription.planVersion.plan.name, s.subscription.cycle, s.subscription.periodEnd]), links: due.map((s) => `/schools/${s.id}`) },
      };
    },
  },
  usage: {
    title: "Usage and adoption", permission: "reports.usage",
    async run({ schools }) {
      const catalog = await prisma.erpModule.findMany({ orderBy: { sort: "asc" } });
      const h = M.headline(schools);
      const live = schools.filter((s) => ["TRIAL", "ACTIVE", "GRACE"].includes(s.status)).map((s) => ({ s, a: M.computeAccess({ ...s, subscription: s.subscription && { ...s.subscription, addOns: s.subscription.addOns.filter((x) => x.status === "ACTIVE") } }, catalog) }));
      return {
        kpis: [kpi("total_users", h.users.students + h.users.parents + h.users.teachers + h.users.staff), kpi("active_users", h.users.active)],
        charts: [{ title: "Users by type", data: [["Students", h.users.students], ["Parents", h.users.parents], ["Teachers", h.users.teachers], ["Staff", h.users.staff]].map(([label, value]) => ({ label, value })) }, { title: "Schools that have each module", data: catalog.filter((m) => m.group !== "CORE").map((m) => ({ label: m.name, value: live.filter((x) => x.a.modules.find((y) => y.key === m.key).available).length })).sort((a, b) => b.value - a.value) }],
        note: "User, storage and SMS counts arrive from the school panel once schools use it.",
        table: { title: "Usage against limits", columns: ["School", "Students", "Student limit", "Storage (MB)", "Storage limit (GB)", "SMS used", "SMS limit"], rows: live.map(({ s, a }) => [s.name, s.usage?.students ?? 0, a.limits.students, s.usage?.storageMb ?? 0, a.limits.storageGb, s.usage?.smsUsed ?? 0, a.limits.smsCredits]), links: live.map(({ s }) => `/schools/${s.id}`) },
      };
    },
  },
  support: {
    title: "Support performance", permission: "reports.support",
    async run({ ids, from, to, prevFrom, prevTo }) {
      const get = async (a, b) => {
        const t = await prisma.ticket.findMany({ where: { schoolId: { in: ids }, mergedIntoId: null, createdAt: M.within(a, b) }, include: { school: { select: { name: true } }, assignee: { select: { name: true } } } });
        const now = new Date();
        const bad = (x) => x.breached || (!x.respondedAt && !x.pausedAt && x.respondBy < now) || (!x.resolvedAt && !x.pausedAt && x.resolveBy < now);
        return { t, bad, first: avg(t.filter((x) => x.respondedAt).map((x) => hoursBetween(x.createdAt, x.respondedAt))), done: avg(t.filter((x) => x.resolvedAt).map((x) => hoursBetween(x.createdAt, x.resolvedAt))), sla: pct(t.filter((x) => !bad(x)).length, t.length), rating: avg(t.filter((x) => x.rating).map((x) => x.rating)) };
      };
      const [n, p] = await Promise.all([get(from, to), get(prevFrom, prevTo)]);
      const late = n.t.filter(n.bad);
      return {
        kpis: [{ key: "volume", label: "Tickets", definition: "Tickets created in the period. Merged duplicates are left out.", value: n.t.length, type: "number", previous: p.t.length }, kpi("first_response", n.first, "hours", p.first), kpi("resolution", n.done, "hours", p.done), kpi("sla", n.sla, "percent", p.sla), kpi("satisfaction", n.rating, "rating", p.rating)],
        charts: [{ title: "Tickets by category", data: M.group(n.t, (x) => x.category) }, { title: "Tickets by priority", data: M.group(n.t, (x) => x.priority).sort((a, b) => a.label.localeCompare(b.label)) }, { title: "Tickets by school (top 10)", data: M.group(n.t, (x) => x.school.name).slice(0, 10) }],
        table: { title: "Tickets past their target", columns: ["Number", "School", "Subject", "Priority", "Status", "Assigned to"], rows: late.map((x) => [x.number, x.school.name, x.subject, x.priority, x.status, x.assignee?.name ?? "Nobody"]), links: late.map((x) => `/support/${x.id}`) },
      };
    },
  },
  health: {
    title: "School health", permission: "reports.usage",
    async run({ schools }) {
      const rows = await M.healthScores(schools);
      const n = (l) => rows.filter((x) => x.level === l).length;
      return {
        kpis: [["Healthy", n("Healthy")], ["Watch", n("Watch")], ["At risk", n("At risk")]].map(([label, value]) => ({ key: label, label, value, type: "number", definition: M.DEFINITIONS.health[1] })), charts: [],
        note: rows.some((x) => x.partial) ? "Some scores use only payments and tickets, because the school panel has not sent usage yet." : null,
        table: { title: "Lowest scores first", columns: ["School", "Score", "Level", "Open tickets", "Payment overdue", "Days since last sign-in"], rows: rows.map((x) => [x.name, x.score, x.level, x.openTickets, x.overdue ? "Yes" : "No", x.idleDays ?? "No data"]), links: rows.map((x) => `/schools/${x.id}`) },
      };
    },
  },
};

async function buildReport(key, query, scope = {}) {
  const report = REPORTS[key] ?? fail(404, "Report not found");
  const schools = await M.loadSchools(M.schoolWhere(query, scope));
  const out = await report.run({ schools, ids: schools.map((s) => s.id), ...M.range(query) });
  return { key, title: report.title, asOf: new Date(), ...out };
}

r.get("/reports", async (req) => Object.entries(REPORTS).filter(([, x]) => req.actor.can(x.permission)).map(([key, x]) => ({ key, title: x.title })));
r.get("/reports/definitions", async () => Object.entries(M.DEFINITIONS).map(([key, [label, text]]) => ({ key, label, text })));
r.get("/reports/schedules", allow("reports.export"), async (req) => (await prisma.reportSchedule.findMany({ orderBy: { createdAt: "desc" } })).filter((s) => REPORTS[s.report] && req.actor.can(REPORTS[s.report].permission)));
r.post("/reports/schedules", allow("reports.export"), async (req) => {
  const b = z.object({ report: z.enum(Object.keys(REPORTS)), frequency: z.enum(["DAILY", "WEEKLY", "MONTHLY"]), userIds: z.array(uuid).min(1, "Choose who receives it").max(20) }).parse(req.body);
  if (!req.actor.can(REPORTS[b.report].permission)) fail(403, "You cannot see this report");
  const users = await prisma.platformUser.findMany({ where: { id: { in: b.userIds }, status: "ACTIVE" } });
  const roles = await prisma.role.findMany({ where: { permissions: { has: REPORTS[b.report].permission } } });
  const blocked = b.userIds.filter((id) => !users.find((u) => u.id === id)?.roles.some((k) => roles.some((x) => x.key === k)));
  if (blocked.length) fail(400, "Everyone on the list must be active and allowed to see this report");
  const s = await prisma.reportSchedule.create({ data: { ...b, createdBy: req.actor.name, nextRunAt: addDays(startOfDay(), 1 + 8 / 24) } });
  await audit(req.actor, { action: "reports.schedule", entity: "report", entityId: s.id, after: b });
});
r.delete("/reports/schedules/:id", allow("reports.export"), async (req) => {
  await prisma.reportSchedule.delete({ where: { id: uuid.parse(req.params.id) } });
  await audit(req.actor, { action: "reports.schedule_delete", entity: "report", entityId: req.params.id });
});
r.get("/reports/:key", async (req, res) => {
  const report = REPORTS[req.params.key] ?? fail(404, "Report not found");
  await new Promise((resolve, reject) => { allow(report.permission)(req, res, resolve).catch(reject); });
  const out = await buildReport(req.params.key, req.query, req.schoolScope);
  if (req.query.format === "csv") return sendCsv(req, res, `report-${req.params.key}`, out.table.rows.map((row) => Object.fromEntries(out.table.columns.map((c, i) => [c, row[i]]))));
  return out;
});

// Dashboard: each part is only built when the person may see it.
r.get("/dashboard", allow("dashboard.view"), async (req) => {
  const can = req.actor.can;
  const q = req.query;
  const { from, to, prevFrom, prevTo } = M.range(q);
  const schools = await M.loadSchools(M.schoolWhere(q, req.schoolScope));
  const ids = schools.map((s) => s.id);
  const h = M.headline(schools);
  const now = new Date();
  const { subscriptions } = await getSettings();
  const out = { asOf: now, kpis: [], alerts: [] };
  const link = (k, to_) => ({ ...k, link: to_ });
  // Every part reads its own data, so they run at the same time.
  await Promise.all([
    (async () => {
      if (can("schools.view") || can("reports.growth")) {
        const started = (a, b) => M.events(ids, ["STARTED", "CONVERTED"], a, b).then((e) => new Set(e.map((x) => x.schoolId)).size);
        const [fresh_, before] = await Promise.all([started(from, to), started(prevFrom, prevTo)]);
        out.kpis.push(link(kpi("total_schools", h.total), "/schools?status=REGISTERED,PENDING_VERIFICATION,VERIFIED,TRIAL,ACTIVE,GRACE,SUSPENDED,CANCELLED&test=no"), link(kpi("active_schools", h.active), "/schools?status=ACTIVE,GRACE&test=no"), link(kpi("trial_schools", h.trial), "/schools?status=TRIAL&test=no"), link(kpi("new_schools", fresh_, "number", before), "/reports/subscriptions"));
        out.byStatus = M.group(schools.filter((s) => !["ARCHIVED", "DELETED"].includes(s.status)), (s) => s.status);
        out.byPlan = M.group(schools.filter((s) => M.isActive(s) || M.isTrial(s)), (s) => s.subscription.planVersion.plan.name);
        out.byState = M.group(schools.filter((s) => !["ARCHIVED", "DELETED"].includes(s.status)), (s) => s.state).slice(0, 8);
      }
    })(),
    (async () => {
      if (can("reports.revenue")) {
        const [n, p, due, trend] = await Promise.all([M.money(ids, from, to), M.money(ids, prevFrom, prevTo), M.outstanding(ids), M.mrrTrend(ids, 6, h.mrr)]);
        out.revenue = [link(kpi("mrr", h.mrr, "money"), "/reports/revenue"), link(kpi("arr", h.arr, "money"), "/reports/revenue"), link(kpi("collections", n.collections, "money", p.collections), "/billing/payments?status=VERIFIED"), link(kpi("outstanding", due.total, "money"), "/billing?status=OVERDUE"), link(kpi("refunds", n.refunds, "money", p.refunds), "/billing/credit-notes")];
        out.mrrTrend = trend;
      }
    })(),
    (async () => {
      if (can("subscriptions.view")) {
        const due = (d) => schools.filter((s) => ["ACTIVE", "DUE"].includes(s.subscription?.status) && s.subscription.periodEnd < addDays(startOfDay(), d + 1)).length;
        out.renewals = { d7: due(7), d15: due(15), d30: due(30), grace: schools.filter((s) => s.status === "GRACE").length, expired: schools.filter((s) => s.subscription?.status === "EXPIRED").length };
        for (const s of schools.filter((x) => M.isTrial(x) && x.subscription.trialEndsAt < addDays(now, 5))) out.alerts.push({ level: "warning", title: `Trial ending: ${s.name}`, detail: s.subscription.trialEndsAt, link: `/schools/${s.id}` });
        const overs = schools.filter((s) => ["TRIAL", "ACTIVE", "GRACE"].includes(s.status) && s.usage?.students >= ((s.subscription?.planVersion.students ?? Infinity) * subscriptions.usageWarning) / 100);
        for (const s of overs) out.alerts.push({ level: "warning", title: `Near the student limit: ${s.name}`, detail: `${s.usage.students} of ${s.subscription.planVersion.students}`, link: `/schools/${s.id}` });
      }
    })(),
    (async () => {
      if (can("billing.view")) {
        const [overdue, proofs] = await Promise.all([prisma.invoice.count({ where: { schoolId: { in: ids }, status: "OVERDUE" } }), prisma.payment.count({ where: { schoolId: { in: ids }, status: "PENDING" } })]);
        if (overdue) out.alerts.push({ level: "critical", title: `${overdue} overdue invoice${overdue > 1 ? "s" : ""}`, link: "/billing?status=OVERDUE" });
        if (proofs) out.alerts.push({ level: "warning", title: `${proofs} payment${proofs > 1 ? "s" : ""} to check`, link: "/billing/payments?status=PENDING" });
      }
    })(),
    (async () => {
      if (can("schools.verify")) {
        const n = schools.filter((s) => ["REGISTERED", "PENDING_VERIFICATION"].includes(s.status)).length;
        if (n) out.alerts.push({ level: "warning", title: `${n} school${n > 1 ? "s" : ""} to verify`, link: "/schools?status=REGISTERED,PENDING_VERIFICATION" });
      }
    })(),
    (async () => {
      const waiting = await prisma.approval.count({ where: { status: "PENDING", permission: { in: [...req.actor.permissions] }, OR: [{ requestedById: null }, { requestedById: { not: req.actor.id } }] } });
      if (waiting) out.alerts.push({ level: "warning", title: `${waiting} approval${waiting > 1 ? "s" : ""} waiting for you`, link: "/approvals" });
    })(),
    (async () => {
      if (can("owner.approve") && (await prisma.platformUser.count({ where: { status: "ACTIVE", roles: { has: "OWNER" } } })) < 2) out.alerts.push({ level: "critical", title: "Add a second Platform Owner", detail: "Refunds, critical settings and messages to all schools need a second person.", link: "/users" });
    })(),
    (async () => {
      if (can("support.view")) {
        const open = await prisma.ticket.findMany({ where: { school: { AND: [req.schoolScope, { isTest: false }] }, status: { in: OPEN_STATUSES }, mergedIntoId: null }, select: { priority: true, pausedAt: true, resolveBy: true, respondBy: true, respondedAt: true, assigneeId: true } });
        const answered = await prisma.ticket.findMany({ where: { school: { AND: [req.schoolScope, { isTest: false }] }, createdAt: M.within(from, to), respondedAt: { not: null } }, select: { createdAt: true, respondedAt: true } });
        const breached = open.filter((t) => !t.pausedAt && (t.resolveBy < now || (!t.respondedAt && t.respondBy < now))).length;
        out.support = { open: open.length, urgent: open.filter((t) => ["P1", "P2"].includes(t.priority)).length, breached, mine: open.filter((t) => t.assigneeId === req.actor.id).length, firstResponse: avg(answered.map((t) => hoursBetween(t.createdAt, t.respondedAt))) };
        if (breached) out.alerts.push({ level: "critical", title: `${breached} ticket${breached > 1 ? "s" : ""} past the target time`, link: "/support?sla=breached" });
      }
    })(),
    (async () => {
      if (can("settings.integrations") || can("owner.approve")) {
        const [items, failed] = await Promise.all([prisma.integration.findMany({ where: { key: { in: ["email", "razorpay", "storage"] } } }), prisma.delivery.count({ where: { status: "FAILED", createdAt: { gt: addDays(now, -1) } } })]);
        out.system = { integrations: items.map((i) => ({ key: i.key, name: i.name, ready: i.key === "email" ? env.hasSmtp : i.key === "razorpay" ? env.hasRazorpay : true, ok: i.lastTestOk, testedAt: i.lastTestAt })), failedMessages: failed, storageMb: schools.reduce((n, s) => n + (s.usage?.storageMb ?? 0), 0), smsUsed: schools.reduce((n, s) => n + (s.usage?.smsUsed ?? 0), 0), activeUsers: h.users.active };
        for (const i of out.system.integrations.filter((x) => x.ready && x.ok === false)) out.alerts.push({ level: "critical", title: `${i.name} is not working`, link: "/settings/integrations" });
      }
    })(),
    (async () => {
      if (can("schools.view") || can("audit.view")) {
        // Payment and invoice actions stay out of sight for people without billing access.
        const actions = ["schools.create", "schools.status", "subscriptions", "plans", ...(can("billing.view") ? ["billing.payment", "billing.credit_note"] : [])];
        out.activity = (await prisma.auditLog.findMany({ where: { result: "SUCCESS", OR: actions.map((a) => ({ action: { startsWith: a } })), ...(req.session.user.scope === "ASSIGNED" ? { schoolId: { in: ids } } : {}) }, orderBy: { id: "desc" }, take: 8, select: { id: true, at: true, userName: true, action: true, schoolId: true } })).map((a) => ({ ...a, id: String(a.id), school: schools.find((s) => s.id === a.schoolId)?.name }));
      }
    })(),
  ]);
  if (can("reports.usage") || can("reports.growth")) out.kpis.push(link(kpi("total_users", h.users.students + h.users.parents + h.users.teachers + h.users.staff), can("reports.usage") ? "/reports/usage" : null));
  out.alerts.sort((a, b) => a.level.localeCompare(b.level));
  return out;
});

module.exports = { routes: r, buildReport, REPORTS };
