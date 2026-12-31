const prisma = require("../config/prisma");
const { getSettings } = require("../lib/settings");
const { audit } = require("../lib/audit");
const { notify, notifySchool, notifyTeam } = require("../lib/mail");
const { addDays, addMonths, daysBetween, rupees, showDate, startOfDay } = require("../lib/util");
const B = require("./billing");
const { changeStatus } = require("./schools");
const { schoolAccess } = require("./modules");
const { dispatch, sendQueue } = require("./notify");
const { OPEN_STATUSES } = require("./support");

const LIVE = ["TRIAL", "ACTIVE", "GRACE"];

async function trials(now, s) {
  for (const sub of await prisma.subscription.findMany({ where: { status: { in: ["TRIAL", "EXPIRED"] }, startedAt: null, trialEndsAt: { not: null }, school: { status: "TRIAL" } }, include: { school: true } })) {
    const left = daysBetween(now, sub.trialEndsAt);
    if (sub.status === "TRIAL" && sub.trialEndsAt <= now) {
      await prisma.subscription.update({ where: { id: sub.id }, data: { status: "EXPIRED" } });
      await B.subEvent(sub.schoolId, "TRIAL_ENDED", "Trial ended without payment", 0, 0, null);
      await notifySchool(sub.schoolId, "school_status", { title: "Your trial has ended", message: `Access is now read-only. Choose a plan within ${s.subscriptions.conversionDays} days to continue.` });
    } else if (sub.status === "EXPIRED" && addDays(sub.trialEndsAt, s.subscriptions.conversionDays) <= now) await changeStatus(sub.schoolId, "SUSPENDED", { reason: "Trial ended without a paid plan" });
    else if (sub.status === "TRIAL" && [7, 3, 1].includes(left) && (await once(`trial:${sub.id}:${+sub.trialEndsAt}:${left}`))) await notifySchool(sub.schoolId, "trial_ending", { date: showDate(sub.trialEndsAt) });
  }
}

/** True the first time a key is seen, so a reminder is sent once even after a restart. */
async function once(key) {
  const { count } = await prisma.numberSeries.createMany({ data: { key: `once:${key}`, last: 1 }, skipDuplicates: true });
  return count === 1;
}

async function renewals(now, s) {
  const subs = await prisma.subscription.findMany({ where: { status: { in: ["ACTIVE", "DUE", "GRACE"] }, periodEnd: { not: null } }, include: B.subInclude });
  for (const sub of subs) {
    // A scheduled downgrade takes over when the old cycle ends.
    if (sub.nextPlanId && sub.nextAt <= now) {
      const before = B.mrrOf(sub);
      const version = await B.currentVersion(sub.nextPlanId);
      await prisma.subscription.update({ where: { id: sub.id }, data: { planVersionId: version.id, cycle: sub.nextCycle ?? sub.cycle, nextPlanId: null, nextCycle: null, nextAt: null } });
      await B.subEvent(sub.schoolId, "DOWNGRADED", `${sub.planVersion.plan.name} to ${version.plan.name}`, before, B.mrrOf(await B.loadSub(sub.schoolId)), null);
      continue;
    }
    if (sub.cancelAt) {
      if (sub.cancelAt <= now) {
        const before = B.mrrOf(sub);
        await prisma.subscription.update({ where: { id: sub.id }, data: { status: "CANCELLED" } });
        await B.subEvent(sub.schoolId, "CANCELLED", "Ended at the end of the paid cycle", before, 0, null);
        await changeStatus(sub.schoolId, "CANCELLED", { reason: "Subscription cancelled" });
      }
      continue;
    }
    const left = daysBetween(now, sub.periodEnd);
    if (left <= s.billing.renewalInvoiceDays && !(await prisma.invoice.count({ where: { schoolId: sub.schoolId, type: "RENEWAL", periodStart: sub.periodEnd, status: { notIn: ["CANCELLED"] } } }))) {
      if (sub.autoRenew) await B.renewalInvoice(sub);
      if (sub.status === "ACTIVE") await prisma.subscription.update({ where: { id: sub.id }, data: { status: "DUE" } });
    }
    if (left > 0 && s.billing.renewalReminders.includes(left) && (await once(`renew:${sub.id}:${+sub.periodEnd}:${left}`))) {
      const inv = await prisma.invoice.findFirst({ where: { schoolId: sub.schoolId, type: "RENEWAL", periodStart: sub.periodEnd } });
      if (inv?.status !== "PAID") await notifySchool(sub.schoolId, "renewal_reminder", { date: showDate(sub.periodEnd), details: inv ? `Invoice ${inv.number}: ${rupees(B.balance(inv))}\n${B.payText(inv, s.billing)}` : "" });
    }
    // Without a renewal invoice the subscription still ends after the grace period.
    if (!sub.autoRenew && sub.periodEnd <= now) await prisma.subscription.update({ where: { id: sub.id }, data: { cancelAt: sub.periodEnd } });
  }
  for (const item of await prisma.subscriptionAddOn.findMany({ where: { status: "ACTIVE", endsAt: { lte: now }, subscription: { status: { in: ["CANCELLED", "EXPIRED"] } } } })) await prisma.subscriptionAddOn.update({ where: { id: item.id }, data: { status: "ENDED" } });
}

async function dunning(now, s) {
  for (const inv of await prisma.invoice.findMany({ where: { status: { in: B.OPEN }, dueAt: { lt: now } }, include: { school: true } })) {
    if (inv.status !== "OVERDUE") await prisma.invoice.updateMany({ where: { id: inv.id, status: inv.status }, data: { status: "OVERDUE" } });
    const late = Math.floor((now - inv.dueAt) / 86_400_000);
    if (s.billing.overdueReminders.includes(late) && (await once(`overdue:${inv.id}:${late}`))) await notifySchool(inv.schoolId, "invoice_overdue", { number: inv.number, amount: rupees(B.balance(inv)), date: showDate(inv.dueAt), pay: B.payText(inv, s.billing) });
    if (inv.type === "RENEWAL" && inv.school.status === "ACTIVE") {
      await changeStatus(inv.schoolId, "GRACE", { reason: `Invoice ${inv.number} is overdue` });
      await prisma.school.update({ where: { id: inv.schoolId }, data: { graceEndsAt: addDays(inv.dueAt, s.billing.graceDays) } });
      await prisma.subscription.updateMany({ where: { schoolId: inv.schoolId }, data: { status: "GRACE" } });
    }
  }
  for (const school of await prisma.school.findMany({ where: { status: "GRACE", graceEndsAt: { lte: now } } })) {
    const sub = await B.loadSub(school.id);
    if (sub?.status === "GRACE") {
      await prisma.subscription.update({ where: { id: sub.id }, data: { status: "EXPIRED" } });
      await B.subEvent(school.id, "EXPIRED", "Grace period ended without payment", B.mrrOf(sub), 0, null);
    }
    if (s.billing.autoSuspend) await changeStatus(school.id, "SUSPENDED", { reason: "Non-payment: grace period ended" });
    else if (!(await prisma.approval.count({ where: { type: "SCHOOL_SUSPEND", schoolId: school.id, status: "PENDING" } })) && (await once(`suspend:${school.id}:${+school.graceEndsAt}`))) {
      await prisma.approval.create({ data: { type: "SCHOOL_SUSPEND", title: `Suspend ${school.name}`, payload: { category: "Non-payment" }, reason: "The grace period ended without payment", permission: "schools.manage", schoolId: school.id, requestedBy: "System" } });
      await notifyTeam("schools.manage", "Suspension needs approval", `${school.name} did not pay within the grace period.`);
    }
  }
}

async function onlinePayments() {
  const open = await prisma.invoice.findMany({ where: { status: { in: B.OPEN }, paymentLinkId: { not: null } }, take: 50, orderBy: { issuedAt: "desc" } });
  for (const inv of open) await B.syncLink(inv, null).catch((e) => console.error("Razorpay check:", e.message));
}

async function lifecycle(now) {
  for (const x of await prisma.school.findMany({ where: { status: "CANCELLED", exportUntil: { lte: now } } })) await changeStatus(x.id, "ARCHIVED", { reason: "Export window closed" });
  await prisma.impersonation.updateMany({ where: { status: "ACTIVE", expiresAt: { lte: now } }, data: { status: "ENDED", endedAt: now } });
  await prisma.session.updateMany({ where: { revokedAt: null, user: { accessUntil: { lte: now } } }, data: { revokedAt: now } });
  for (const u of await prisma.platformUser.findMany({ where: { status: "ACTIVE", accessUntil: { gt: now, lt: addDays(now, 3) } } })) if (await once(`access:${u.id}:${+u.accessUntil}`)) await notify("security_alert", u.email, { name: u.name, title: "Your access ends soon", message: `Your access ends on ${showDate(u.accessUntil)}.` });
}

async function overrides(now) {
  const names = Object.fromEntries((await prisma.erpModule.findMany()).map((m) => [m.key, m.name]));
  for (const o of await prisma.moduleOverride.findMany({ where: { active: true, endsAt: { not: null } } })) {
    const left = daysBetween(now, o.endsAt);
    if (o.endsAt <= now) {
      await prisma.moduleOverride.update({ where: { id: o.id }, data: { active: false, endedAt: now } });
      await audit(null, { action: "modules.override_expired", entity: "module", entityId: o.moduleKey, schoolId: o.schoolId, before: { enabled: o.enabled } });
      await notifySchool(o.schoolId, "module_change", { title: `${names[o.moduleKey]} exception ended`, message: `The temporary change to ${names[o.moduleKey]} has ended. Any data is kept.` });
    } else {
      const mark = left <= 1 ? "1" : left <= 7 ? "7" : null;
      if (!mark || o.warned.includes(mark)) continue;
      await prisma.moduleOverride.update({ where: { id: o.id }, data: { warned: { push: mark } } });
      if (o.enabled) await notifySchool(o.schoolId, "module_change", { title: `${names[o.moduleKey]} ends on ${showDate(o.endsAt)}`, message: `Your temporary access to ${names[o.moduleKey]} ends on ${showDate(o.endsAt)}.` });
    }
  }
}

async function usage(now, s) {
  for (const u of await prisma.schoolUsage.findMany({ where: { school: { status: { in: LIVE } }, OR: [{ students: { gt: 0 } }, { storageMb: { gt: 0 } }, { smsUsed: { gt: 0 } }] } })) {
    const { limits } = await schoolAccess(u.schoolId);
    for (const [name, used, limit] of [["student", u.students, limits.students], ["storage", u.storageMb / 1024, limits.storageGb], ["SMS", u.smsUsed, limits.smsCredits]]) {
      const percent = limit ? Math.floor((used / limit) * 100) : 0;
      const step = percent >= 100 ? 100 : percent >= s.subscriptions.usageWarning ? s.subscriptions.usageWarning : 0;
      if (step && (await once(`usage:${u.schoolId}:${name}:${step}:${now.getUTCFullYear()}-${now.getUTCMonth()}`))) await notifySchool(u.schoolId, "usage_warning", { percent, limit: name });
    }
  }
}

async function tickets(now, s) {
  for (const t of await prisma.ticket.findMany({ where: { status: { in: OPEN_STATUSES }, mergedIntoId: null }, include: { assignee: true } })) {
    if (t.status === "WAITING" && t.pausedAt) {
      const days = Math.floor((now - t.pausedAt) / 86_400_000);
      if (days >= s.support.autoCloseDays && t.priority !== "P1") {
        await prisma.ticket.update({ where: { id: t.id }, data: { status: "CLOSED", closedAt: now, resolvedAt: now, pausedAt: null, resolutionNote: "Closed because the school did not reply" } });
        await prisma.ticketMessage.create({ data: { ticketId: t.id, kind: "SYSTEM", author: "System", body: "Closed automatically because the school did not reply" } });
        await audit(null, { action: "support.auto_close", entity: "ticket", entityId: t.id, schoolId: t.schoolId });
      } else if (t.waitReminders < s.support.waitReminders.length && days >= s.support.waitReminders[t.waitReminders]) {
        await prisma.ticket.update({ where: { id: t.id }, data: { waitReminders: { increment: 1 } } });
        await notifySchool(t.schoolId, "ticket_update", { number: t.number, subject: t.subject, title: "We are waiting for your reply", message: "Please reply so we can continue. The ticket closes by itself without a reply." });
      }
      continue;
    }
    const due = t.respondedAt ? t.resolveBy : t.respondBy;
    if (due < now && !t.breached) {
      await prisma.ticket.update({ where: { id: t.id }, data: { breached: true } });
      await audit(null, { action: "support.sla_breach", entity: "ticket", entityId: t.id, schoolId: t.schoolId });
      await notifyTeam("support.lead", `Ticket ${t.number} missed its target`, `${t.subject} (${t.priority}). Assigned to ${t.assignee?.name ?? "nobody"}.`);
    } else if (!t.breached && !t.breachWarned && due - now < Math.max(15 * 60_000, (due - t.createdAt) * 0.2)) {
      await prisma.ticket.update({ where: { id: t.id }, data: { breachWarned: true } });
      if (t.assignee) await notify("platform_alert", t.assignee.email, { name: t.assignee.name, title: `Ticket ${t.number} is close to its target`, message: t.subject });
    }
  }
}

async function messages(now, s) {
  for (const a of await prisma.announcement.findMany({ where: { status: "SCHEDULED", OR: [{ scheduledAt: null }, { scheduledAt: { lte: now } }] } })) await dispatch(a.id);
  const old = await prisma.approval.findMany({ where: { status: "PENDING", createdAt: { lt: new Date(now - s.notifications.alertEscalationHours * 3_600_000) } } });
  for (const a of old) if (await once(`approval:${a.id}`)) await notifyTeam("owner.approve", "An approval is still waiting", `${a.title}\nRequested by ${a.requestedBy} on ${showDate(a.createdAt)}.`);
  await sendQueue();
}

async function reports(now) {
  const { buildReport, REPORTS } = require("../modules/reports");
  for (const x of await prisma.reportSchedule.findMany({ where: { active: true, nextRunAt: { lte: now } } })) {
    const next = x.frequency === "DAILY" ? addDays(x.nextRunAt, 1) : x.frequency === "WEEKLY" ? addDays(x.nextRunAt, 7) : addMonths(x.nextRunAt, 1);
    const claimed = await prisma.reportSchedule.updateMany({ where: { id: x.id, nextRunAt: x.nextRunAt }, data: { lastRunAt: now, nextRunAt: next <= now ? addDays(startOfDay(), 1 + 8 / 24) : next } });
    if (!claimed.count) continue;
    const out = await buildReport(x.report, {});
    const show = (k) => (k.value === null || k.value === undefined ? "No data" : k.type === "money" ? rupees(k.value) : k.type === "percent" ? `${k.value}%` : String(Math.round(k.value * 10) / 10));
    const roles = (await prisma.role.findMany({ where: { permissions: { has: REPORTS[x.report].permission } } })).map((y) => y.key);
    for (const u of await prisma.platformUser.findMany({ where: { id: { in: x.userIds }, status: "ACTIVE", scope: "ALL", roles: { hasSome: roles } } })) await notify("platform_alert", u.email, { name: u.name, title: `${out.title} report`, message: out.kpis.map((k) => `${k.label}: ${show(k)}`).join("\n") });
  }
}

const JOBS = { trials, renewals, dunning, onlinePayments, lifecycle, overrides, usage, tickets, messages, reports };
let running = false;
async function runJobs(only) {
  if (running) return;
  running = true;
  try {
    const s = await getSettings();
    for (const [name, job] of Object.entries(JOBS)) {
      if (only && !only.includes(name)) continue;
      await job(new Date(), s).catch((e) => console.error(`Job ${name} failed:`, e.message));
    }
  } finally { running = false; }
}
/** Runs every 5 minutes while the server is on. */
function startJobs() {
  setTimeout(runJobs, 10_000).unref();
  setInterval(runJobs, 5 * 60_000).unref();
}

module.exports = { runJobs, startJobs };
