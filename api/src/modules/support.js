const prisma = require("../config/prisma");
const { router, sendCsv } = require("../lib/http");
const { fail, z, text, optionalText, reason, uuid, paging, sorting, contains, addDays } = require("../lib/util");
const { allow, schoolFor } = require("../lib/auth");
const { audit } = require("../lib/audit");
const { getSettings } = require("../lib/settings");
const { notifySchool, notify, later } = require("../lib/mail");
const { rawFile, saveFile, sendFile } = require("../lib/files");
const { CATEGORIES, OPEN_STATUSES, deadlines, route } = require("../services/support");

const r = router();
const PRIORITY = z.enum(["P1", "P2", "P3", "P4"]);
const system = (ticketId, body, author) => prisma.ticketMessage.create({ data: { ticketId, kind: "SYSTEM", body, author } });
const tell = (t, title, message) => later(notifySchool(t.schoolId, "ticket_update", { number: t.number, subject: t.subject, title, message }));

r.get("/tickets/options", allow("support.view"), async () => ({ categories: CATEGORIES, canned: await prisma.cannedResponse.findMany({ orderBy: { title: "asc" } }) }));
r.get("/tickets", allow("support.view"), async (req, res) => {
  const { q, status, priority, category, assignee, schoolId, sla } = req.query;
  const now = new Date();
  const where = {
    AND: [{ school: req.schoolScope }, { mergedIntoId: null },
      status === "open" ? { status: { in: OPEN_STATUSES } } : status ? { status: { in: String(status).split(",") } } : {},
      priority ? { priority: String(priority) } : {}, category ? { category: String(category) } : {}, schoolId ? { schoolId: uuid.parse(schoolId) } : {},
      assignee === "me" ? { assigneeId: req.actor.id } : assignee === "none" ? { assigneeId: null } : assignee ? { assigneeId: uuid.parse(assignee) } : {},
      sla === "breached" ? { OR: [{ breached: true }, { status: { in: OPEN_STATUSES }, pausedAt: null, resolveBy: { lt: now } }] } : {},
      q ? { OR: [{ number: contains(q) }, { subject: contains(q) }, { school: { name: contains(q) } }] } : {}],
  };
  const orderBy = sorting(req.query, ["number", "priority", "status", "createdAt", "resolveBy"], [{ priority: "asc" }, { createdAt: "asc" }]);
  const include = { school: { select: { id: true, name: true, code: true } }, assignee: { select: { id: true, name: true } } };
  if (req.query.format === "csv") return sendCsv(req, res, "tickets", (await prisma.ticket.findMany({ where, include, orderBy })).map((t) => ({ Number: t.number, School: t.school.name, Subject: t.subject, Category: t.category, Priority: t.priority, Status: t.status, Assigned: t.assignee?.name, Created: t.createdAt, Responded: t.respondedAt, Resolved: t.resolvedAt, "SLA breached": t.breached ? "Yes" : "No", Rating: t.rating })));
  const p = paging(req.query);
  const [rows, total] = await Promise.all([prisma.ticket.findMany({ where, include, orderBy, skip: p.skip, take: p.take }), prisma.ticket.count({ where })]);
  return { rows, total };
});

const findTicket = async (req, include) => {
  const t = await prisma.ticket.findUnique({ where: { id: uuid.parse(req.params.id) }, include });
  if (!t) fail(404, "Ticket not found");
  await schoolFor(req, t.schoolId);
  return t;
};
r.post("/tickets", allow("support.handle"), async (req) => {
  const b = z.object({ schoolId: uuid, subject: text(150), description: text(5000), category: z.enum(CATEGORIES), priority: PRIORITY, moduleKey: optionalText(40), source: z.enum(["AGENT", "EMAIL"]).default("AGENT"), previousId: uuid.nullish() }).parse(req.body);
  const s = await schoolFor(req, b.schoolId, { subscription: { include: { planVersion: { include: { plan: true } } } } });
  if (s.status === "SUSPENDED" && !["Billing and subscription", "Account and access", "Data request"].includes(b.category)) fail(409, "A suspended school can only raise billing, account and data tickets");
  if (b.category === "Security concern" && !["P1", "P2"].includes(b.priority)) b.priority = "P2";
  // Priority support moves a low ticket one step up.
  if (s.subscription?.planVersion.plan.supportLevel === "PRIORITY" && b.priority === "P4") b.priority = "P3";
  const { last } = await prisma.numberSeries.upsert({ where: { key: "TICKET" }, create: { key: "TICKET", last: 1001 }, update: { last: { increment: 1 } } });
  const assigneeId = await route(b.category, s.id);
  const t = await prisma.ticket.create({ data: { ...b, number: `T-${last}`, assigneeId, ...(await deadlines(b.priority)) } });
  await audit(req.actor, { action: "support.create", entity: "ticket", entityId: t.id, schoolId: s.id, after: { number: t.number, category: b.category, priority: b.priority } });
  tell(t, "We received your ticket", b.description);
  if (assigneeId && assigneeId !== req.actor.id) {
    const u = await prisma.platformUser.findUnique({ where: { id: assigneeId } });
    later(notify("platform_alert", u.email, { name: u.name, title: `New ticket ${t.number}`, message: `${s.name}: ${t.subject} (${t.priority})` }));
  }
  return { id: t.id, number: t.number };
});
r.get("/tickets/:id", allow("support.view"), async (req) => {
  const t = await findTicket(req, { school: { select: { id: true, name: true, code: true, status: true, email: true } }, assignee: { select: { id: true, name: true } }, messages: { orderBy: { createdAt: "asc" } }, incident: { select: { id: true, title: true, status: true } } });
  const [merged, views] = await Promise.all([
    prisma.ticket.findMany({ where: { mergedIntoId: t.id }, select: { id: true, number: true, subject: true } }),
    prisma.impersonation.findMany({ where: { ticketId: t.id }, orderBy: { createdAt: "desc" } }),
  ]);
  return { ...t, messages: t.messages.map(({ storedName, ...m }) => ({ ...m, hasFile: Boolean(storedName) })), merged, views };
});

// The clock stops while we wait for the school, and the deadline moves by the same time.
async function resume(t) {
  if (!t.pausedAt) return {};
  const ms = Date.now() - t.pausedAt;
  return { pausedAt: null, waitReminders: 0, resolveBy: new Date(t.resolveBy.getTime() + ms), respondBy: t.respondedAt ? t.respondBy : new Date(t.respondBy.getTime() + ms) };
}
r.post("/tickets/:id/messages", allow("support.handle"), async (req) => {
  const b = z.object({ kind: z.enum(["REPLY", "INTERNAL", "SCHOOL"]), body: text(5000), wait: z.boolean().default(false) }).parse(req.body);
  const t = await findTicket(req, { school: true });
  if (t.status === "CLOSED") fail(409, "This ticket is closed");
  // SCHOOL records what the school answered by phone or email.
  const m = await prisma.ticketMessage.create({ data: { ticketId: t.id, kind: b.kind === "INTERNAL" ? "INTERNAL" : "REPLY", fromSchool: b.kind === "SCHOOL", author: b.kind === "SCHOOL" ? `${t.school.name} (added by ${req.actor.name})` : req.actor.name, body: b.body } });
  if (b.kind === "SCHOOL") await prisma.ticket.update({ where: { id: t.id }, data: { ...(await resume(t)), status: t.status === "WAITING" ? "IN_PROGRESS" : t.status } });
  if (b.kind === "REPLY") {
    const now = new Date();
    const data = { ...(t.pausedAt && !b.wait ? await resume(t) : {}), status: b.wait ? "WAITING" : ["NEW", "OPEN", "REOPENED", "WAITING"].includes(t.status) ? "IN_PROGRESS" : t.status };
    if (!t.respondedAt) Object.assign(data, { respondedAt: now, breached: t.breached || now > t.respondBy });
    if (b.wait && !t.pausedAt) data.pausedAt = now;
    await prisma.ticket.update({ where: { id: t.id }, data });
    tell(t, "New reply", b.body);
  }
  return { id: m.id };
});
r.post("/tickets/:id/messages/:mid/file", allow("support.handle"), rawFile, async (req) => {
  const t = await findTicket(req);
  const f = await saveFile(req);
  await prisma.ticketMessage.updateMany({ where: { id: uuid.parse(req.params.mid), ticketId: t.id, storedName: null }, data: { fileName: f.fileName, storedName: f.storedName } });
});
r.get("/tickets/:id/messages/:mid/file", allow("support.view"), async (req, res) => {
  const t = await findTicket(req);
  const m = await prisma.ticketMessage.findFirst({ where: { id: uuid.parse(req.params.mid), ticketId: t.id } });
  await audit(req.actor, { action: "support.file_view", entity: "ticket", entityId: t.id, schoolId: t.schoolId });
  await sendFile(res, m?.storedName, m?.fileName);
});
r.post("/tickets/:id/status", allow("support.handle"), async (req) => {
  const b = z.object({ status: z.enum(["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED", "REOPENED"]), note: optionalText(2000) }).parse(req.body);
  const t = await findTicket(req);
  const data = { status: b.status, ...(await resume(t)) };
  const now = new Date();
  if (["RESOLVED", "CLOSED"].includes(b.status)) {
    const note = b.note ?? t.resolutionNote;
    if (!note && (b.status === "RESOLVED" || t.priority === "P1")) fail(400, "Write a resolution note first");
    if (t.priority === "P1" && t.incidentId && b.status === "CLOSED" && !(await prisma.incident.findUnique({ where: { id: t.incidentId } })).cause) fail(409, "Add the cause summary to the incident first");
    Object.assign(data, { resolutionNote: note, resolvedAt: t.resolvedAt ?? now, breached: t.breached || (!t.resolvedAt && now > (data.resolveBy ?? t.resolveBy)) });
    if (b.status === "CLOSED") data.closedAt = now;
  }
  if (b.status === "REOPENED") {
    const { support } = await getSettings();
    if (!["RESOLVED", "CLOSED"].includes(t.status)) fail(409, "Only a resolved ticket can be reopened");
    if (t.closedAt && addDays(t.closedAt, support.reopenDays) < now) fail(409, `A ticket can be reopened within ${support.reopenDays} days. Create a new one linked to it.`);
    Object.assign(data, { closedAt: null, resolvedAt: null, ...(await deadlines(t.priority)) });
  }
  await prisma.ticket.update({ where: { id: t.id }, data });
  await system(t.id, `Status changed to ${b.status.replace("_", " ").toLowerCase()}${b.note ? `: ${b.note}` : ""}`, req.actor.name);
  await audit(req.actor, { action: "support.status", entity: "ticket", entityId: t.id, schoolId: t.schoolId, before: { status: t.status }, after: { status: b.status }, reason: b.note });
  if (["RESOLVED", "CLOSED", "REOPENED"].includes(b.status)) tell(t, `Ticket ${b.status.toLowerCase()}`, b.note ?? "Thank you for your patience.");
});
r.post("/tickets/:id/priority", allow("support.handle"), async (req) => {
  const b = z.object({ priority: PRIORITY, reason }).parse(req.body);
  const t = await findTicket(req);
  if (t.category === "Security concern" && !["P1", "P2"].includes(b.priority)) fail(409, "Security concerns stay P1 or P2");
  await prisma.ticket.update({ where: { id: t.id }, data: { priority: b.priority, breachWarned: false, ...(await deadlines(b.priority, t.createdAt)) } });
  await system(t.id, `Priority changed from ${t.priority} to ${b.priority}: ${b.reason}`, req.actor.name);
  await audit(req.actor, { action: "support.priority", entity: "ticket", entityId: t.id, schoolId: t.schoolId, before: { priority: t.priority }, after: { priority: b.priority }, reason: b.reason });
});
r.post("/tickets/:id/assign", allow("support.lead"), async (req) => {
  const b = z.object({ userId: uuid }).parse(req.body);
  const t = await findTicket(req);
  const u = await prisma.platformUser.findFirst({ where: { id: b.userId, status: "ACTIVE" }, include: { assignments: { where: { schoolId: t.schoolId } } } });
  if (!u) fail(404, "Team member not found");
  // Someone with a limited scope gets a week of access to this school.
  if (u.scope === "ASSIGNED" && !u.assignments.length) await prisma.schoolAssignment.create({ data: { schoolId: t.schoolId, userId: u.id, until: addDays(new Date(), 7) } });
  await prisma.ticket.update({ where: { id: t.id }, data: { assigneeId: u.id, status: t.status === "NEW" ? "OPEN" : t.status } });
  await system(t.id, `Assigned to ${u.name}`, req.actor.name);
  await audit(req.actor, { action: "support.assign", entity: "ticket", entityId: t.id, schoolId: t.schoolId, before: { assigneeId: t.assigneeId }, after: { assignee: u.name } });
  if (u.id !== req.actor.id) later(notify("platform_alert", u.email, { name: u.name, title: `Ticket ${t.number} is yours`, message: t.subject }));
});
r.post("/tickets/:id/escalate", allow("support.handle"), async (req) => {
  const b = z.object({ reason }).parse(req.body);
  const t = await findTicket(req);
  if (t.level >= 3) fail(409, "This ticket is already with the Owner");
  const level = t.level + 1;
  await prisma.ticket.update({ where: { id: t.id }, data: { level, status: "ESCALATED", ...(await resume(t)) } });
  await system(t.id, `Escalated to the ${level === 2 ? "support lead" : "Platform Owner"}: ${b.reason}`, req.actor.name);
  await audit(req.actor, { action: "support.escalate", entity: "ticket", entityId: t.id, schoolId: t.schoolId, before: { level: t.level }, after: { level }, reason: b.reason });
  const { notifyTeam } = require("../lib/mail");
  later(notifyTeam(level === 2 ? "support.lead" : "owner.approve", `Ticket ${t.number} escalated`, `${t.subject}\nReason: ${b.reason}`));
});
r.post("/tickets/:id/merge", allow("support.lead"), async (req) => {
  const b = z.object({ number: text(20) }).parse(req.body);
  const t = await findTicket(req);
  const into = await prisma.ticket.findUnique({ where: { number: b.number.toUpperCase() } });
  if (!into || into.id === t.id || into.schoolId !== t.schoolId || into.mergedIntoId) fail(400, "Enter another ticket number of the same school");
  await prisma.$transaction([
    prisma.ticket.update({ where: { id: t.id }, data: { mergedIntoId: into.id, status: "CLOSED", closedAt: new Date(), resolutionNote: `Merged into ${into.number}` } }),
    prisma.ticket.updateMany({ where: { mergedIntoId: t.id }, data: { mergedIntoId: into.id } }),
    prisma.ticketMessage.create({ data: { ticketId: into.id, kind: "SYSTEM", author: req.actor.name, body: `${t.number} was merged into this ticket: ${t.subject}\n\n${t.description}` } }),
    audit(req.actor, { action: "support.merge", entity: "ticket", entityId: t.id, schoolId: t.schoolId, after: { into: into.number } }),
  ]);
  tell(t, `Merged with ${into.number}`, `We will answer in ${into.number}.`);
  return { id: into.id };
});
r.post("/tickets/:id/school", allow("support.lead"), async (req) => {
  const b = z.object({ schoolId: uuid, reason }).parse(req.body);
  const t = await findTicket(req);
  await schoolFor(req, b.schoolId);
  await prisma.ticket.update({ where: { id: t.id }, data: { schoolId: b.schoolId } });
  await audit(req.actor, { action: "support.school_change", entity: "ticket", entityId: t.id, schoolId: b.schoolId, before: { schoolId: t.schoolId }, after: { schoolId: b.schoolId }, reason: b.reason });
});
r.post("/tickets/:id/rating", allow("support.handle"), async (req) => {
  const b = z.object({ rating: z.coerce.number().int().min(1).max(5), comment: optionalText(500) }).parse(req.body);
  const t = await findTicket(req);
  if (!["RESOLVED", "CLOSED"].includes(t.status)) fail(409, "Record the rating after the ticket is resolved");
  await prisma.ticket.update({ where: { id: t.id }, data: { rating: b.rating, ratingComment: b.comment } });
  await audit(req.actor, { action: "support.rating", entity: "ticket", entityId: t.id, schoolId: t.schoolId, after: b });
  if (b.rating <= 2) { const { notifyTeam } = require("../lib/mail"); later(notifyTeam("support.lead", `Low rating on ${t.number}`, `${b.rating} of 5. ${b.comment ?? ""}`)); }
});

// Incidents: one place for an outage that affects many schools.
r.get("/incidents", allow("support.view"), async () => prisma.incident.findMany({ include: { _count: { select: { tickets: true } } }, orderBy: { createdAt: "desc" }, take: 100 }));
r.post("/incidents", allow("support.lead", "notifications.incident"), async (req) => {
  const b = z.object({ title: text(150), impact: text(1000), ticketIds: z.array(uuid).default([]) }).parse(req.body);
  const i = await prisma.incident.create({ data: { title: b.title, impact: b.impact, createdBy: req.actor.name, updates: [{ at: new Date(), by: req.actor.name, body: b.impact }] } });
  if (b.ticketIds.length) await prisma.ticket.updateMany({ where: { id: { in: b.ticketIds } }, data: { incidentId: i.id } });
  await audit(req.actor, { action: "incident.open", entity: "incident", entityId: i.id, after: b });
  return { id: i.id };
});
r.post("/incidents/:id/update", allow("support.lead", "notifications.incident"), async (req) => {
  const b = z.object({ body: text(2000), status: z.enum(["OPEN", "MONITORING", "CLOSED"]), cause: optionalText(2000) }).parse(req.body);
  const i = (await prisma.incident.findUnique({ where: { id: uuid.parse(req.params.id) } })) ?? fail(404, "Incident not found");
  if (b.status === "CLOSED" && !(b.cause ?? i.cause)) fail(400, "Write a short cause summary before closing");
  await prisma.incident.update({ where: { id: i.id }, data: { status: b.status, cause: b.cause ?? i.cause, closedAt: b.status === "CLOSED" ? new Date() : null, updates: [...i.updates, { at: new Date(), by: req.actor.name, body: b.body, status: b.status }] } });
  await audit(req.actor, { action: "incident.update", entity: "incident", entityId: i.id, after: b });
});
r.post("/incidents/:id/tickets", allow("support.lead"), async (req) => {
  const { number } = z.object({ number: text(20) }).parse(req.body);
  const done = await prisma.ticket.updateMany({ where: { number: number.toUpperCase() }, data: { incidentId: uuid.parse(req.params.id) } });
  if (!done.count) fail(404, "Ticket not found");
  await audit(req.actor, { action: "incident.link", entity: "incident", entityId: req.params.id, after: { number } });
});

// Help articles and saved replies.
const articleBody = z.object({ title: text(150), category: z.enum(CATEGORIES), body: text(20_000), status: z.enum(["DRAFT", "PUBLISHED"]) });
r.get("/articles", allow("support.view"), async (req) => prisma.article.findMany({ where: req.query.q ? { OR: [{ title: contains(req.query.q) }, { body: contains(req.query.q) }] } : {}, orderBy: { updatedAt: "desc" } }));
r.post("/articles", allow("support.lead"), async (req) => {
  const a = await prisma.article.create({ data: { ...articleBody.parse(req.body), updatedBy: req.actor.name } });
  await audit(req.actor, { action: "articles.create", entity: "article", entityId: a.id, after: { title: a.title } });
});
r.put("/articles/:id", allow("support.lead"), async (req) => {
  const a = await prisma.article.update({ where: { id: uuid.parse(req.params.id) }, data: { ...articleBody.parse(req.body), updatedBy: req.actor.name } });
  await audit(req.actor, { action: "articles.edit", entity: "article", entityId: a.id, after: { title: a.title, status: a.status } });
});
r.post("/canned", allow("support.lead"), async (req) => {
  const c = await prisma.cannedResponse.create({ data: z.object({ title: text(80), body: text(3000) }).parse(req.body) });
  await audit(req.actor, { action: "canned.create", entity: "canned", entityId: c.id, after: { title: c.title } });
});
r.delete("/canned/:id", allow("support.lead"), async (req) => {
  await prisma.cannedResponse.delete({ where: { id: uuid.parse(req.params.id) } });
  await audit(req.actor, { action: "canned.delete", entity: "canned", entityId: req.params.id });
});

module.exports = { routes: r };
