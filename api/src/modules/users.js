const prisma = require("../config/prisma");
const { router, sendCsv } = require("../lib/http");
const { fail, z, email, phone, text, optionalText, reason, uuid, paging, sorting, contains, addDays } = require("../lib/util");
const { allow, fresh } = require("../lib/auth");
const { audit } = require("../lib/audit");
const { requestApproval, onApproved, decide } = require("../lib/approvals");
const { notify, later } = require("../lib/mail");
const { PERMISSIONS, ALL, SENSITIVE } = require("../data/permissions");
const { sendPasswordLink } = require("./auth");

const r = router();
const shown = { id: true, name: true, email: true, phone: true, status: true, roles: true, scope: true, scopeStates: true, accessUntil: true, lockedAt: true, lastLoginAt: true, lastReviewedAt: true, createdAt: true };
const rolePermissions = async (keys) => new Set((await prisma.role.findMany({ where: { key: { in: keys } } })).flatMap((x) => x.permissions));

/** Nobody can give another person more access than they hold. */
async function checkGrant(actor, keys) {
  const roles = await prisma.role.findMany({ where: { key: { in: keys } } });
  if (roles.length !== new Set(keys).size) fail(400, "Unknown role");
  if (actor.can("roles.manage")) return new Set(roles.flatMap((x) => x.permissions));
  if (keys.includes("OWNER")) fail(403, "Only an Owner can add another Owner");
  // Admins may assign the approved system roles. Custom roles must stay within their own access.
  const extra = roles.filter((x) => !x.isSystem).flatMap((x) => x.permissions).filter((p) => !actor.can(p));
  if (extra.length) fail(403, "You cannot give more access than you have");
  return new Set(roles.flatMap((x) => x.permissions));
}
async function protectLastOwner(user, message = "At least one active Owner must remain") {
  if (!user.roles.includes("OWNER") || user.status !== "ACTIVE") return;
  if ((await prisma.platformUser.count({ where: { status: "ACTIVE", roles: { has: "OWNER" }, id: { not: user.id } } })) < 1) fail(409, message);
}
const findUser = async (id) => (await prisma.platformUser.findUnique({ where: { id: uuid.parse(id) } })) ?? fail(404, "Team member not found");
const revokeAll = (userId) => prisma.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });

r.get("/users", allow("users.view"), async (req, res) => {
  const { q, status, role } = req.query;
  const where = { ...(q ? { OR: [{ name: contains(q) }, { email: contains(q) }] } : {}), ...(status ? { status: String(status) } : {}), ...(role ? { roles: { has: String(role) } } : {}) };
  const orderBy = sorting(req.query, ["name", "status", "lastLoginAt", "createdAt"], { createdAt: "asc" });
  if (req.query.format === "csv") {
    const all = await prisma.platformUser.findMany({ where, orderBy, select: shown });
    return sendCsv(req, res, "team", all.map((u) => ({ Name: u.name, Email: u.email, Roles: u.roles.join(" "), Status: u.status, Scope: u.scope, "Last login": u.lastLoginAt })));
  }
  const p = paging(req.query);
  const [rows, total] = await Promise.all([prisma.platformUser.findMany({ where, orderBy, skip: p.skip, take: p.take, select: shown }), prisma.platformUser.count({ where })]);
  return { rows, total };
});

// Small list for pickers, such as ticket assignment.
r.get("/users/names", async () => prisma.platformUser.findMany({ where: { status: "ACTIVE" }, select: { id: true, name: true, roles: true }, orderBy: { name: "asc" } }));

r.get("/users/:id", allow("users.view"), async (req) => {
  const id = uuid.parse(req.params.id);
  const user = await prisma.platformUser.findUnique({ where: { id }, select: { ...shown, assignments: { include: { school: { select: { id: true, name: true, code: true } } } } } });
  if (!user) fail(404, "Team member not found");
  const [events, reviews, openTickets] = await Promise.all([
    prisma.loginEvent.findMany({ where: { userId: id }, orderBy: { at: "desc" }, take: 20 }),
    prisma.accessReview.findMany({ where: { userId: id }, orderBy: { at: "desc" }, take: 10 }),
    prisma.ticket.count({ where: { assigneeId: id, status: { notIn: ["RESOLVED", "CLOSED"] } } }),
  ]);
  return { ...user, events: events.map((e) => ({ ...e, id: String(e.id) })), reviews, openTickets };
});

const inviteBody = z.object({ name: text(100), email, phone, roles: z.array(z.string()).min(1, "Choose a role"), scope: z.enum(["ALL", "ASSIGNED"]), scopeStates: z.array(z.string()).default([]), accessUntil: z.coerce.date().nullish(), reason: optionalText(500) });
onApproved("USER_INVITE", async ({ payload, approver }) => {
  if (await prisma.platformUser.findFirst({ where: { OR: [{ email: payload.email }, { phone: payload.phone }] } })) fail(409, "This email or phone is already used by a team member");
  const user = await prisma.platformUser.create({ data: payload });
  await audit(approver, { action: "users.invite", entity: "user", entityId: user.id, after: payload });
  return sendPasswordLink(user, "platform_invite");
});
r.post("/users", allow("users.manage"), async (req) => {
  const { reason: why, ...body } = inviteBody.parse(req.body);
  const granted = await checkGrant(req.actor, body.roles);
  if (await prisma.platformUser.findFirst({ where: { OR: [{ email: body.email }, { phone: body.phone }] } })) fail(409, "This email or phone is already used by a team member");
  if (await prisma.schoolUser.count({ where: { email: body.email } })) fail(409, "This email belongs to a school account. Use a different one.");
  const sensitive = SENSITIVE.some((p) => granted.has(p));
  return requestApproval(req.actor, { type: "USER_INVITE", title: `Invite ${body.name} as ${body.roles.join(", ")}`, payload: body, reason: why ?? "New team member", permission: sensitive ? "owner.approve" : "users.manage" });
});

r.post("/users/:id/invite", allow("users.manage"), async (req) => {
  const user = await findUser(req.params.id);
  if (user.status === "DEACTIVATED") fail(409, "This account is deactivated");
  await checkGrant(req.actor, user.roles);
  // A link that sets a password is as good as signing in, so only an Owner may reset another Owner.
  if (user.roles.includes("OWNER") && !req.actor.can("roles.manage")) fail(403, "Only an Owner can do this");
  await audit(req.actor, { action: "users.password_link", entity: "user", entityId: user.id });
  const out = await sendPasswordLink(user, user.status === "INVITED" ? "platform_invite" : "password_reset");
  // Links for active accounts only ever go to their own inbox.
  if (user.status === "ACTIVE") return { emailed: out.emailed };
  return out;
});

onApproved("ROLE_CHANGE", async ({ payload, approver, reason: why }) => {
  const user = await findUser(payload.userId);
  if (user.roles.includes("OWNER") && !payload.roles.includes("OWNER")) await protectLastOwner(user);
  const { userId, ...data } = payload;
  await prisma.platformUser.update({ where: { id: userId }, data });
  await audit(approver, { action: "users.role_change", entity: "user", entityId: userId, before: { roles: user.roles, scope: user.scope, accessUntil: user.accessUntil }, after: data, reason: why });
  later(notify("security_alert", user.email, { name: user.name, title: "Your access changed", message: `Your roles are now: ${payload.roles.join(", ")}.` }));
});
r.post("/users/:id/access", allow("users.manage"), async (req) => {
  const body = z.object({ roles: z.array(z.string()).min(1), scope: z.enum(["ALL", "ASSIGNED"]), scopeStates: z.array(z.string()).default([]), accessUntil: z.coerce.date().nullish(), reason }).parse(req.body);
  const user = await findUser(req.params.id);
  if (user.id === req.actor.id) fail(403, "You cannot change your own access");
  if (user.roles.includes("OWNER") && !req.actor.can("roles.manage")) fail(403, "Only an Owner can change another Owner");
  await checkGrant(req.actor, body.roles);
  if (body.accessUntil && body.accessUntil < new Date()) fail(400, "The end date must be in the future");
  const { reason: why, ...data } = body;
  return requestApproval(req.actor, { type: "ROLE_CHANGE", title: `Change access of ${user.name} to ${body.roles.join(", ")}`, payload: { userId: user.id, ...data }, reason: why, permission: "owner.approve" });
});

r.patch("/users/:id", async (req) => {
  const user = await findUser(req.params.id);
  if (user.id !== req.actor.id && !req.actor.can("users.manage")) fail(403, "You do not have access to this");
  if (user.roles.includes("OWNER") && user.id !== req.actor.id && !req.actor.can("roles.manage")) fail(403, "Only an Owner can change another Owner");
  const body = z.object({ name: text(100), phone }).parse(req.body);
  if (await prisma.platformUser.count({ where: { phone: body.phone, id: { not: user.id } } })) fail(409, "This phone is already used");
  await prisma.platformUser.update({ where: { id: user.id }, data: body });
  await audit(req.actor, { action: "users.edit", entity: "user", entityId: user.id, before: { name: user.name, phone: user.phone }, after: body });
});

// Offboarding: ends access at once and hands the work to someone else.
r.post("/users/:id/deactivate", allow("users.manage"), async (req) => {
  const body = z.object({ reason, reassignTo: uuid.nullish() }).parse(req.body);
  const user = await findUser(req.params.id);
  if (user.id === req.actor.id) fail(403, "You cannot deactivate yourself");
  if (user.roles.includes("OWNER") && !req.actor.can("roles.manage")) fail(403, "Only an Owner can deactivate an Owner");
  await protectLastOwner(user);
  const openTickets = await prisma.ticket.count({ where: { assigneeId: user.id, status: { notIn: ["RESOLVED", "CLOSED"] } } });
  if (body.reassignTo) {
    const to = await findUser(body.reassignTo);
    if (to.status !== "ACTIVE" || to.id === user.id) fail(400, "Choose an active team member");
    const schools = await prisma.schoolAssignment.findMany({ where: { userId: user.id } });
    await prisma.schoolAssignment.createMany({ data: schools.map((s) => ({ schoolId: s.schoolId, userId: to.id, until: s.until })), skipDuplicates: true });
  }
  await prisma.$transaction([
    prisma.platformUser.update({ where: { id: user.id }, data: { status: "DEACTIVATED", inviteTokenHash: null } }),
    revokeAll(user.id),
    prisma.schoolAssignment.deleteMany({ where: { userId: user.id } }),
    prisma.ticket.updateMany({ where: { assigneeId: user.id, status: { notIn: ["RESOLVED", "CLOSED"] } }, data: { assigneeId: body.reassignTo ?? null } }),
    audit(req.actor, { action: "users.deactivate", entity: "user", entityId: user.id, after: { reassignTo: body.reassignTo, tickets: openTickets }, reason: body.reason }),
  ]);
  for (const s of await prisma.reportSchedule.findMany({ where: { userIds: { has: user.id } } })) await prisma.reportSchedule.update({ where: { id: s.id }, data: { userIds: s.userIds.filter((x) => x !== user.id) } });
});
r.post("/users/:id/activate", allow("users.manage"), async (req) => {
  const body = z.object({ reason }).parse(req.body);
  const user = await findUser(req.params.id);
  await checkGrant(req.actor, user.roles);
  if (user.status !== "DEACTIVATED") fail(409, "This account is not deactivated");
  await prisma.platformUser.update({ where: { id: user.id }, data: { status: user.passwordHash ? "ACTIVE" : "INVITED", accessUntil: null } });
  await audit(req.actor, { action: "users.activate", entity: "user", entityId: user.id, reason: body.reason });
});
r.post("/users/:id/unlock", allow("users.manage"), async (req) => {
  const user = await findUser(req.params.id);
  await prisma.platformUser.update({ where: { id: user.id }, data: { lockedAt: null, failedAttempts: 0 } });
  await audit(req.actor, { action: "users.unlock", entity: "user", entityId: user.id });
});
r.post("/users/:id/review", allow("users.manage"), async (req) => {
  const body = z.object({ decision: z.enum(["KEEP", "CHANGE", "REMOVE"]), note: optionalText(500) }).parse(req.body);
  const user = await findUser(req.params.id);
  if (user.id === req.actor.id) fail(403, "Someone else must review your access");
  await prisma.accessReview.create({ data: { userId: user.id, userName: user.name, reviewerId: req.actor.id, reviewer: req.actor.name, ...body } });
  await prisma.platformUser.update({ where: { id: user.id }, data: { lastReviewedAt: new Date() } });
  await audit(req.actor, { action: "users.review", entity: "user", entityId: user.id, after: body });
});
r.post("/users/:id/schools", allow("schools.assign"), async (req) => {
  const body = z.object({ schoolIds: z.array(uuid).max(200), until: z.coerce.date().nullish() }).parse(req.body);
  const user = await findUser(req.params.id);
  await prisma.$transaction([
    prisma.schoolAssignment.deleteMany({ where: { userId: user.id } }),
    prisma.schoolAssignment.createMany({ data: body.schoolIds.map((schoolId) => ({ schoolId, userId: user.id, until: body.until ?? null })) }),
    audit(req.actor, { action: "users.assign_schools", entity: "user", entityId: user.id, after: body }),
  ]);
});

// Roles and the permission matrix.
r.get("/roles", async () => {
  const [roles, users] = await Promise.all([prisma.role.findMany({ orderBy: { createdAt: "asc" } }), prisma.platformUser.findMany({ where: { status: { not: "DEACTIVATED" } }, select: { roles: true } })]);
  return { groups: PERMISSIONS, roles: roles.map((x) => ({ ...x, users: users.filter((u) => u.roles.includes(x.key)).length })) };
});
const roleBody = z.object({ name: text(60), description: text(200), permissions: z.array(z.enum(ALL)).min(1, "Choose at least one permission"), reason });
r.post("/roles", allow("roles.manage"), fresh, async (req) => {
  const { reason: why, ...body } = roleBody.parse(req.body);
  const key = body.name.toUpperCase().replace(/[^A-Z0-9]+/g, "_").slice(0, 40);
  if (await prisma.role.count({ where: { key } })) fail(409, "A role with this name already exists");
  await prisma.role.create({ data: { key, ...body } });
  await audit(req.actor, { action: "roles.create", entity: "role", entityId: key, after: body, reason: why });
});
r.put("/roles/:key", allow("roles.manage"), fresh, async (req) => {
  const { reason: why, ...body } = roleBody.parse(req.body);
  const role = await prisma.role.findUnique({ where: { key: req.params.key } });
  if (!role) fail(404, "Role not found");
  if (role.isSystem) fail(409, "Built-in roles follow the agreed matrix. Create a custom role instead.");
  await prisma.role.update({ where: { key: role.key }, data: body });
  await audit(req.actor, { action: "roles.edit", entity: "role", entityId: role.key, before: { permissions: role.permissions }, after: body, reason: why });
});

// Sessions and login history.
r.get("/security/sessions", allow("security.view"), async () => {
  const rows = await prisma.session.findMany({ where: { revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { lastSeenAt: "desc" }, take: 200, include: { user: { select: { name: true, email: true } } } });
  return { rows: rows.map(({ tokenHash, ...s }) => s), total: rows.length };
});
r.delete("/security/sessions/:id", allow("security.manage"), async (req) => {
  const s = await prisma.session.update({ where: { id: uuid.parse(req.params.id) }, data: { revokedAt: new Date() } });
  await audit(req.actor, { action: "security.end_session", entity: "user", entityId: s.userId });
});
r.get("/security/logins", allow("security.view", "audit.view"), async (req) => {
  const p = paging(req.query);
  const where = { ...(req.query.q ? { email: contains(req.query.q) } : {}), ...(req.query.result ? { success: req.query.result === "success" } : {}) };
  const [rows, total, failures] = await Promise.all([
    prisma.loginEvent.findMany({ where, orderBy: { at: "desc" }, skip: p.skip, take: p.take }), prisma.loginEvent.count({ where }),
    prisma.loginEvent.count({ where: { success: false, at: { gt: addDays(new Date(), -1) } } }),
  ]);
  return { rows: rows.map((e) => ({ ...e, id: String(e.id) })), total, failures };
});

// Approvals: one queue for the whole panel.
r.get("/approvals", async (req) => {
  const p = paging(req.query);
  const status = String(req.query.status || "PENDING");
  const where = { ...(status === "ALL" ? {} : { status }), OR: [{ permission: { in: [...req.actor.permissions] } }, { requestedById: req.actor.id }] };
  const [rows, total] = await Promise.all([prisma.approval.findMany({ where, orderBy: { createdAt: "desc" }, skip: p.skip, take: p.take }), prisma.approval.count({ where })]);
  return { rows: rows.map((a) => ({ ...a, canDecide: a.status === "PENDING" && a.requestedById !== req.actor.id && req.actor.can(a.permission) })), total };
});
r.post("/approvals/:id/decide", fresh, async (req) => {
  const body = z.object({ approve: z.boolean(), note: optionalText(500) }).parse(req.body);
  return decide(req.actor, uuid.parse(req.params.id), body.approve, body.note);
});
r.post("/approvals/:id/cancel", async (req) => {
  const done = await prisma.approval.updateMany({ where: { id: uuid.parse(req.params.id), requestedById: req.actor.id, status: "PENDING" }, data: { status: "CANCELLED", decidedAt: new Date() } });
  if (!done.count) fail(409, "This request cannot be cancelled");
});

module.exports = { routes: r };
