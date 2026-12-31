const prisma = require("../config/prisma");
const { fail } = require("./util");
const { audit } = require("./audit");
const { notifyTeam, later } = require("./mail");

// Each module registers what happens when its request is approved.
const handlers = {};
const onApproved = (type, run) => { handlers[type] = run; };

/**
 * Asks for a second person's approval.
 * strict: nobody may approve their own request, whatever their role.
 * Otherwise a person who already holds the approving permission acts at once, and it is logged.
 */
async function requestApproval(actor, { type, title, payload, reason, permission, strict = false, schoolId = null }) {
  if (!strict && actor.can(permission)) {
    const result = await handlers[type]({ payload, actor, approver: actor, reason, schoolId });
    return { approved: true, result };
  }
  if (schoolId || payload.key) {
    const same = await prisma.approval.findMany({ where: { type, schoolId, status: "PENDING" } });
    if (same.some((a) => JSON.stringify(a.payload) === JSON.stringify(payload))) fail(409, "The same request is already waiting for approval");
  }
  const approval = await prisma.approval.create({ data: { type, title, payload, reason, permission, strict, schoolId, requestedById: actor.id, requestedBy: actor.name } });
  await audit(actor, { action: "approval.request", entity: "approval", entityId: approval.id, schoolId, after: { type, title, payload }, reason });
  later(notifyTeam(permission, "Approval needed", `${actor.name} asked for: ${title}\nReason: ${reason}`));
  return { approved: false, approvalId: approval.id, message: "Sent for approval" };
}

async function decide(actor, id, approve, note) {
  const a = await prisma.approval.findUnique({ where: { id } });
  if (!a) fail(404, "Request not found");
  if (a.status !== "PENDING") fail(409, "This request was already decided");
  if (!actor.can(a.permission)) fail(403, "You cannot decide this request");
  if (a.requestedById === actor.id) fail(403, "You cannot approve your own request");
  if (!approve && !note) fail(400, "Please give a reason for rejecting");
  // Claiming the row first means two people cannot both approve it.
  const status = approve ? "APPROVED" : "REJECTED";
  const claimed = await prisma.approval.updateMany({
    where: { id, status: "PENDING" }, data: { status, decidedById: actor.id, decidedBy: actor.name, decisionNote: note || null, decidedAt: new Date() },
  });
  if (!claimed.count) fail(409, "This request was already decided");
  let result;
  if (approve) {
    try {
      // Requests raised by the scheduled jobs have no person behind them.
      const requester = a.requestedById ? await prisma.platformUser.findUnique({ where: { id: a.requestedById } }) : { id: null, name: a.requestedBy, roles: [] };
      result = await handlers[a.type]({ payload: a.payload, actor: { id: requester.id, name: requester.name, roles: requester.roles }, approver: actor, reason: a.reason, schoolId: a.schoolId });
    } catch (error) {
      await prisma.approval.update({ where: { id }, data: { status: "PENDING", decidedById: null, decidedBy: null, decidedAt: null, decisionNote: null } });
      throw error;
    }
  }
  await audit(actor, { action: approve ? "approval.approve" : "approval.reject", entity: "approval", entityId: id, schoolId: a.schoolId, after: { type: a.type, title: a.title, requestedBy: a.requestedBy }, reason: note || a.reason });
  return { status, result };
}

module.exports = { requestApproval, onApproved, decide };
