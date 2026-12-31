const prisma = require("../config/prisma");
const env = require("../config/env");
const { router, sendCsv } = require("../lib/http");
const { fail, z, text, optionalText, reason, uuid, paging, contains, addDays } = require("../lib/util");
const { allow, fresh } = require("../lib/auth");
const { audit } = require("../lib/audit");
const { requestApproval } = require("../lib/approvals");
const { send } = require("../lib/mail");
const { audience, isEveryone, dispatch, sendQueue } = require("../services/notify");

const r = router();
const list = z.array(z.string().max(100)).max(500).default([]);
const target = z.object({ statuses: list, plans: list, states: list, boards: list, schoolIds: list, module: optionalText(40), ownersOnly: z.boolean().default(false) });
const body = z.object({
  title: text(150), body: text(5000), type: z.enum(["CRITICAL", "SERVICE", "PROMOTIONAL"]), kind: z.enum(["GENERAL", "MAINTENANCE", "INCIDENT", "CORRECTION"]).default("GENERAL"),
  channels: z.array(z.enum(["BANNER", "EMAIL", "SMS", "WHATSAPP", "PUSH"])).min(1, "Choose a channel"), target, needsAck: z.boolean().default(false),
  scheduledAt: z.coerce.date().nullish(), bannerUntil: z.coerce.date().nullish(), startsAt: z.coerce.date().nullish(), minutes: z.coerce.number().int().min(1).nullish(),
});
const SENDERS = ["notifications.send", "notifications.incident"];
function check(req, b) {
  if (!req.actor.can("notifications.send") && !["MAINTENANCE", "INCIDENT"].includes(b.kind)) fail(403, "You can only send maintenance and incident notices");
  if (b.kind === "MAINTENANCE" && (!b.startsAt || !b.minutes)) fail(400, "Enter when the maintenance starts and how long it takes");
  if (b.channels.includes("BANNER") && !b.bannerUntil) fail(400, "Choose when the banner disappears");
}
const find = async (id) => (await prisma.announcement.findUnique({ where: { id: uuid.parse(id) } })) ?? fail(404, "Announcement not found");

r.get("/announcements", allow("notifications.view"), async (req) => {
  const p = paging(req.query);
  const where = { ...(req.query.status ? { status: String(req.query.status) } : {}), ...(req.query.type ? { type: String(req.query.type) } : {}), ...(req.query.q ? { title: contains(req.query.q) } : {}) };
  const [rows, total] = await Promise.all([prisma.announcement.findMany({ where, orderBy: { createdAt: "desc" }, skip: p.skip, take: p.take }), prisma.announcement.count({ where })]);
  return { rows, total };
});
r.get("/announcements/:id", allow("notifications.view"), async (req) => {
  const a = await find(req.params.id);
  const [groups, read, ack] = await Promise.all([
    prisma.delivery.groupBy({ by: ["channel", "status"], where: { announcementId: a.id }, _count: true }),
    prisma.delivery.count({ where: { announcementId: a.id, readAt: { not: null } } }), prisma.delivery.count({ where: { announcementId: a.id, ackAt: { not: null } } }),
  ]);
  return { ...a, stats: groups.map((g) => ({ channel: g.channel, status: g.status, count: g._count })), read, ack };
});
// The exact number of schools and people, shown before anything is sent.
r.post("/announcements/count", allow(...SENDERS), async (req) => {
  const b = z.object({ target, type: z.string(), channels: z.array(z.string()) }).parse(req.body);
  const schools = await audience(b.target, b.type);
  const people = schools.reduce((n, s) => n + s.users.length, 0);
  return { schools: schools.length, people, messages: (b.channels.includes("BANNER") ? schools.length : 0) + people * b.channels.filter((c) => c !== "BANNER").length, everyone: isEveryone(b.target) };
});
r.post("/announcements", allow(...SENDERS), async (req) => {
  const b = body.parse(req.body);
  check(req, b);
  const a = await prisma.announcement.create({ data: { ...b, createdBy: req.actor.name } });
  await audit(req.actor, { action: "announcements.create", entity: "announcement", entityId: a.id, after: { title: b.title, type: b.type, channels: b.channels, target: b.target } });
  return { id: a.id };
});
r.put("/announcements/:id", allow(...SENDERS), async (req) => {
  const a = await find(req.params.id);
  if (!["DRAFT", "SCHEDULED"].includes(a.status)) fail(409, "This announcement can no longer be changed");
  const b = body.parse(req.body);
  check(req, b);
  // A changed message goes back to draft, so it is approved again before sending.
  const done = await prisma.announcement.updateMany({ where: { id: a.id, status: a.status }, data: { ...b, status: "DRAFT" } });
  if (!done.count) fail(409, "This announcement has started sending");
  await audit(req.actor, { action: "announcements.edit", entity: "announcement", entityId: a.id, before: { title: a.title, body: a.body }, after: { title: b.title, body: b.body } });
});
r.post("/announcements/:id/test", allow(...SENDERS), async (req) => {
  const a = await find(req.params.id);
  if (!env.hasSmtp) fail(409, "Add the Gmail details to .env.local first");
  await send({ to: req.actor.email, subject: `[Test] ${a.title}`, body: a.body }).catch((e) => fail(502, `Gmail refused the message: ${e.message}`));
});
r.post("/announcements/:id/send", allow(...SENDERS), fresh, async (req) => {
  const b = z.object({ confirmDuplicate: z.boolean().default(false) }).parse(req.body ?? {});
  const a = await find(req.params.id);
  if (a.status !== "DRAFT") fail(409, "This announcement was already sent or is waiting");
  check(req, a);
  const schools = await audience(a.target, a.type);
  if (!schools.length) fail(409, "No school matches this target");
  const twin = await prisma.announcement.findFirst({ where: { id: { not: a.id }, title: a.title, status: { in: ["SENT", "SCHEDULED", "PENDING"] }, createdAt: { gt: addDays(new Date(), -7) } } });
  if (twin && !b.confirmDuplicate) return { duplicate: true };
  if (isEveryone(a.target)) {
    // An urgent incident may go out first. It is logged for the Owner to review.
    if (a.kind === "INCIDENT" && a.type === "CRITICAL") await audit(req.actor, { action: "announcements.urgent", entity: "announcement", entityId: a.id, reason: "Urgent incident sent before approval" });
    else {
      await prisma.announcement.update({ where: { id: a.id }, data: { status: "PENDING", schoolCount: schools.length } });
      return requestApproval(req.actor, { type: "BROADCAST", title: `Send "${a.title}" to all ${schools.length} schools`, payload: { id: a.id }, reason: "Message to all schools", permission: "owner.approve", strict: true });
    }
  }
  await prisma.announcement.update({ where: { id: a.id }, data: { status: "SCHEDULED", schoolCount: schools.length } });
  await audit(req.actor, { action: "announcements.send", entity: "announcement", entityId: a.id, after: { schools: schools.length, scheduledAt: a.scheduledAt } });
  if (a.scheduledAt && a.scheduledAt > new Date()) return { scheduled: true };
  await dispatch(a.id);
  sendQueue().catch((e) => console.error("Email queue:", e.message));
  return { sent: true, schools: schools.length };
});
r.post("/announcements/:id/cancel", allow(...SENDERS), async (req) => {
  const a = await find(req.params.id);
  if (a.status === "SENT") {
    await prisma.announcement.update({ where: { id: a.id }, data: { withdrawnAt: new Date(), bannerUntil: new Date() } });
    await audit(req.actor, { action: "announcements.withdraw", entity: "announcement", entityId: a.id });
    return { message: "The banner was removed. Emails cannot be recalled, so send a correction if needed." };
  }
  const done = await prisma.announcement.updateMany({ where: { id: a.id, status: { in: ["DRAFT", "PENDING", "SCHEDULED"] } }, data: { status: "CANCELLED" } });
  if (!done.count) fail(409, "This announcement cannot be cancelled");
  for (const x of await prisma.approval.findMany({ where: { type: "BROADCAST", status: "PENDING" } })) if (x.payload.id === a.id) await prisma.approval.update({ where: { id: x.id }, data: { status: "CANCELLED" } });
  await audit(req.actor, { action: "announcements.cancel", entity: "announcement", entityId: a.id });
  return { message: "Announcement cancelled" };
});

r.get("/deliveries", allow("notifications.view"), async (req, res) => {
  const { q, status, channel, announcementId } = req.query;
  const where = { ...(status ? { status: String(status) } : {}), ...(channel ? { channel: String(channel) } : {}), ...(announcementId ? { announcementId: uuid.parse(announcementId) } : {}), ...(q ? { OR: [{ recipient: contains(q) }, { subject: contains(q) }] } : {}) };
  if (req.query.format === "csv") return sendCsv(req, res, "deliveries", (await prisma.delivery.findMany({ where, orderBy: { createdAt: "desc" }, take: 50_000 })).map((d) => ({ Date: d.createdAt, Channel: d.channel, To: d.recipient, Subject: d.subject, Status: d.status, Attempts: Math.min(d.attempts, 9), Error: d.error })));
  const p = paging(req.query);
  const [rows, total, groups] = await Promise.all([prisma.delivery.findMany({ where, orderBy: { createdAt: "desc" }, skip: p.skip, take: p.take }), prisma.delivery.count({ where }), prisma.delivery.groupBy({ by: ["status"], where: { createdAt: { gt: addDays(new Date(), -30) } }, _count: true })]);
  return { rows, total, counts: Object.fromEntries(groups.map((g) => [g.status, g._count])) };
});
r.post("/deliveries/:id/retry", allow("notifications.send", "notifications.incident"), async (req) => {
  const d = await prisma.delivery.findUnique({ where: { id: uuid.parse(req.params.id) } });
  if (!d || d.channel !== "EMAIL" || d.status === "SENT" || d.body === "(hidden)") fail(409, "This message cannot be sent again. Codes and links must be asked for again.");
  await prisma.delivery.update({ where: { id: d.id }, data: { status: "QUEUED", attempts: 0, nextTryAt: new Date() } });
  sendQueue().catch(() => {});
});

r.get("/templates", allow("notifications.view"), () => prisma.template.findMany({ orderBy: [{ group: "asc" }, { name: "asc" }] }));
r.put("/templates/:key", allow("notifications.templates", "notifications.billing"), async (req) => {
  const b = z.object({ subject: text(200), body: text(5000), reason }).parse(req.body);
  const t = (await prisma.template.findUnique({ where: { key: req.params.key } })) ?? fail(404, "Template not found");
  if (!req.actor.can("notifications.templates") && t.group !== "BILLING") fail(403, "You can only edit billing templates");
  const used = [...`${b.subject} ${b.body}`.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]);
  const unknown = used.filter((v) => !t.variables.includes(v) && v !== "platform");
  if (unknown.length) fail(400, `Unknown field: {{${unknown[0]}}}`);
  const needed = { login_code: "code", platform_invite: "link", password_reset: "link", school_invite: "link" }[t.key];
  if (needed && !b.body.includes(`{{${needed}}}`)) fail(400, `The message must contain {{${needed}}}`);
  return requestApproval(req.actor, { type: "TEMPLATE", title: `Change the "${t.name}" message`, payload: { key: t.key, subject: b.subject, body: b.body }, reason: b.reason, permission: t.critical ? "owner.approve" : "notifications.view" });
});
const { onApproved } = require("../lib/approvals");
onApproved("TEMPLATE", async ({ payload, approver, reason: why }) => {
  const t = await prisma.template.findUnique({ where: { key: payload.key } });
  await prisma.template.update({ where: { key: t.key }, data: { subject: payload.subject, body: payload.body, version: { increment: 1 } } });
  await audit(approver, { action: "templates.edit", entity: "template", entityId: t.key, before: { subject: t.subject, body: t.body, version: t.version }, after: { subject: payload.subject, body: payload.body, version: t.version + 1 }, reason: why });
});

module.exports = { routes: r };
