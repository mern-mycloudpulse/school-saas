const prisma = require("../config/prisma");
const { audit } = require("../lib/audit");
const { getSettings } = require("../lib/settings");
const { onApproved } = require("../lib/approvals");
const { fail, localParts } = require("../lib/util");
const { computeAccess, accessInclude } = require("./modules");
const { send, transport } = require("../lib/mail");

/** Schools that match a target. Suspended schools only get critical messages. */
async function audience(target, type) {
  const f = [{ status: { in: target.statuses?.length ? target.statuses : ["VERIFIED", "TRIAL", "ACTIVE", "GRACE", ...(type === "CRITICAL" ? ["SUSPENDED"] : [])] } }, { isTest: false }];
  if (type !== "CRITICAL") f.push({ status: { not: "SUSPENDED" } });
  if (type === "PROMOTIONAL") f.push({ promoOptOut: false });
  if (target.plans?.length) f.push({ subscription: { planVersion: { plan: { key: { in: target.plans } } } } });
  if (target.states?.length) f.push({ state: { in: target.states } });
  if (target.boards?.length) f.push({ board: { in: target.boards } });
  if (target.schoolIds?.length) f.push({ id: { in: target.schoolIds } });
  let schools = await prisma.school.findMany({ where: { AND: f }, include: { ...accessInclude, users: { where: { status: { not: "DEACTIVATED" }, role: "SCHOOL_ADMIN", ...(target.ownersOnly ? { isOwner: true } : {}) } } } });
  if (target.module) {
    const catalog = await prisma.erpModule.findMany();
    schools = schools.filter((s) => computeAccess(s, catalog).modules.find((m) => m.key === target.module)?.available);
  }
  return schools;
}
const isEveryone = (t) => !t.statuses?.length && !t.plans?.length && !t.states?.length && !t.boards?.length && !t.schoolIds?.length && !t.module;

/** Queues one message per person and channel. The job sends emails in small batches. */
async function dispatch(id) {
  const claimed = await prisma.announcement.updateMany({ where: { id, status: "SCHEDULED" }, data: { status: "SENT", sentAt: new Date() } });
  if (!claimed.count) return;
  const a = await prisma.announcement.findUnique({ where: { id } });
  const schools = await audience(a.target, a.type);
  const rows = [];
  for (const s of schools) {
    const base = { announcementId: a.id, template: "announcement", schoolId: s.id, subject: a.title, body: a.body };
    if (a.channels.includes("BANNER")) rows.push({ ...base, channel: "BANNER", recipient: s.name, status: "SENT", sentAt: new Date() });
    if (a.channels.includes("EMAIL")) for (const u of s.users) rows.push({ ...base, channel: "EMAIL", recipient: u.email });
    for (const c of a.channels.filter((x) => ["SMS", "WHATSAPP", "PUSH"].includes(x))) for (const u of s.users) rows.push({ ...base, channel: c, recipient: u.phone, status: "FAILED", error: "No provider is connected for this channel", attempts: 99 });
  }
  if (rows.length) await prisma.delivery.createMany({ data: rows });
  await prisma.announcement.update({ where: { id }, data: { schoolCount: schools.length, recipients: rows.length } });
}

/** Sends queued and failed emails, waiting longer after each failure. */
async function sendQueue(limit = 40) {
  if (!transport) return;
  const { notifications } = await getSettings();
  const hour = localParts().hour;
  const quiet = notifications.quietFrom > notifications.quietTo ? hour >= notifications.quietFrom || hour < notifications.quietTo : hour >= notifications.quietFrom && hour < notifications.quietTo;
  const rows = await prisma.delivery.findMany({ where: { channel: "EMAIL", status: { in: ["QUEUED", "FAILED"] }, attempts: { lt: notifications.maxRetries }, nextTryAt: { lte: new Date() } }, include: { announcement: { select: { type: true } } }, orderBy: { createdAt: "asc" }, take: limit });
  for (const d of rows) {
    if (quiet && d.announcement?.type === "PROMOTIONAL") continue;
    // Moving nextTryAt first claims the row, so it is never sent twice.
    const attempts = d.attempts + 1;
    const claimed = await prisma.delivery.updateMany({ where: { id: d.id, attempts: d.attempts }, data: { attempts, nextTryAt: new Date(Date.now() + 2 ** attempts * 5 * 60_000) } });
    if (!claimed.count) continue;
    const footer = d.announcement?.type === "PROMOTIONAL" ? "\n\nTo stop offers like this, reply with STOP." : "";
    try {
      await send({ to: d.recipient, subject: d.subject, body: d.body + footer });
      await prisma.delivery.update({ where: { id: d.id }, data: { status: "SENT", sentAt: new Date(), error: null } });
    } catch (e) {
      await prisma.delivery.update({ where: { id: d.id }, data: { status: "FAILED", error: e.message.slice(0, 300) } });
    }
  }
}

onApproved("BROADCAST", async ({ payload, approver, reason }) => {
  const a = await prisma.announcement.findUnique({ where: { id: payload.id } });
  if (a.status !== "PENDING") fail(409, "This announcement is no longer waiting");
  await prisma.announcement.update({ where: { id: a.id }, data: { status: "SCHEDULED" } });
  await audit(approver, { action: "announcements.approve", entity: "announcement", entityId: a.id, reason });
  if (!a.scheduledAt || a.scheduledAt <= new Date()) await dispatch(a.id);
});

module.exports = { audience, isEveryone, dispatch, sendQueue };
