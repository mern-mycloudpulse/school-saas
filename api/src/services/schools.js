const fs = require("node:fs/promises");
const path = require("node:path");
const prisma = require("../config/prisma");
const { fail, addDays, sha256, randomToken } = require("../lib/util");
const { audit } = require("../lib/audit");
const { getSettings } = require("../lib/settings");
const { notify, notifySchool, later } = require("../lib/mail");
const { onApproved } = require("../lib/approvals");
const env = require("../config/env");

const NEXT = {
  REGISTERED: ["PENDING_VERIFICATION", "VERIFIED", "CANCELLED"],
  PENDING_VERIFICATION: ["VERIFIED", "CANCELLED"],
  VERIFIED: ["TRIAL", "ACTIVE", "CANCELLED"],
  TRIAL: ["ACTIVE", "SUSPENDED", "CANCELLED"],
  ACTIVE: ["GRACE", "SUSPENDED", "CANCELLED"],
  GRACE: ["ACTIVE", "SUSPENDED", "CANCELLED"],
  SUSPENDED: ["ACTIVE", "TRIAL", "GRACE", "CANCELLED"],
  CANCELLED: ["ARCHIVED"],
  ARCHIVED: ["DELETED"],
  DELETED: [],
};
const LABEL = {
  VERIFIED: ["Verified", "Your school is verified."],
  TRIAL: ["Trial started", "Your free trial has started. You have full access to the trial modules."],
  ACTIVE: ["Active", "Your subscription is active."],
  GRACE: ["Payment overdue", "Your payment is overdue. You still have full access for a few days. Please pay to avoid suspension."],
  SUSPENDED: ["Suspended", "Your school is suspended. The School Admin can still read and export data and pay invoices."],
  CANCELLED: ["Cancelled", "Your subscription is cancelled. The School Admin can export data for a limited time."],
  ARCHIVED: ["Archived", "The export window has closed. Your data is kept until the retention period ends."],
};

async function changeStatus(schoolId, to, { actor, reason, effectiveAt }) {
  const school = await prisma.school.findUnique({ where: { id: schoolId } });
  if (school.status === to) return school;
  if (!NEXT[school.status].includes(to)) fail(409, `A school cannot go from ${school.status} to ${to}`);
  if (["TRIAL", "ACTIVE"].includes(to) && !school.verifiedAt && !school.goLiveException) fail(409, "Verify the school first, or ask the Owner for an exception");
  const { retention } = await getSettings();
  const now = new Date();
  const extra = {};
  if (to === "VERIFIED") extra.verifiedAt = now;
  if (to !== "GRACE") extra.graceEndsAt = null;
  if (to === "CANCELLED") Object.assign(extra, { cancelledAt: now, exportUntil: addDays(now, retention.exportDays) });
  if (to === "ARCHIVED") extra.retentionUntil = addDays(now, retention.retentionDays);
  const work = [
    prisma.school.update({ where: { id: schoolId, status: school.status }, data: { status: to, statusReason: reason, ...extra } }),
    prisma.schoolStatusEvent.create({ data: { schoolId, from: school.status, to, reason, by: actor?.name ?? "System", effectiveAt: effectiveAt ?? now } }),
    audit(actor, { action: `schools.status.${to.toLowerCase()}`, entity: "school", entityId: schoolId, schoolId, before: { status: school.status }, after: { status: to }, reason }),
  ];
  let updated;
  try {
    [updated] = await prisma.$transaction(work);
  } catch (error) {
    if (error.code !== "P2025") throw error;
    // Someone else changed the status at the same moment.
    const latest = await prisma.school.findUnique({ where: { id: schoolId } });
    return latest.status === to ? latest : fail(409, "The school's status just changed. Please try again.");
  }
  if (to === "VERIFIED") await completeStep(schoolId, "documents", actor);
  if (LABEL[to] && to !== "VERIFIED") later(notifySchool(schoolId, "school_status", { title: LABEL[to][0], message: `${LABEL[to][1]}${to === "SUSPENDED" ? `\n\nReason: ${reason}` : ""}` }));
  return updated;
}

const completeStep = (schoolId, key, actor) =>
  prisma.onboardingItem.updateMany({ where: { schoolId, key, doneAt: null }, data: { doneAt: new Date(), doneBy: actor?.name ?? "System" } });

/** Creates a single-use set-password link. Only its hash is stored. */
async function inviteSchoolUser(user, school) {
  const { security } = await getSettings();
  const token = randomToken();
  await prisma.schoolUser.update({ where: { id: user.id }, data: { inviteTokenHash: sha256(token), inviteExpiresAt: new Date(Date.now() + security.inviteHours * 3_600_000) } });
  const link = `${env.SCHOOL_WEB_URL}/set-password/${token}`;
  const emailed = await notify("school_invite", user.email, { name: user.name, school: school.name, code: school.code, link, hours: security.inviteHours }, { schoolId: school.id });
  // The link is shown only when the email could not go out.
  return { emailed, link: emailed ? undefined : link };
}

/** Removes personal data. Invoices, payments, consent and audit records stay. */
async function purge(schoolId) {
  const docs = await prisma.schoolDocument.findMany({ where: { schoolId } });
  const gone = "Deleted";
  const tickets = (await prisma.ticket.findMany({ where: { schoolId }, select: { id: true } })).map((t) => t.id);
  const files = await prisma.ticketMessage.findMany({ where: { ticketId: { in: tickets }, storedName: { not: null } } });
  await prisma.$transaction([
    prisma.schoolUser.deleteMany({ where: { schoolId } }),
    prisma.schoolDocument.deleteMany({ where: { schoolId } }),
    prisma.schoolNote.deleteMany({ where: { schoolId } }),
    prisma.schoolUsage.deleteMany({ where: { schoolId } }),
    prisma.ticketMessage.updateMany({ where: { ticketId: { in: tickets } }, data: { body: gone, fileName: null, storedName: null } }),
    prisma.ticket.updateMany({ where: { schoolId }, data: { description: gone } }),
    prisma.school.update({ where: { id: schoolId }, data: { address: gone, phone: "", email: "", website: null, pincode: null, consentBy: null } }),
  ]);
  for (const f of [...docs, ...files]) await fs.rm(path.resolve(__dirname, "../../uploads", f.storedName), { force: true });
}

onApproved("SCHOOL_SUSPEND", async ({ schoolId, approver, reason, payload }) => {
  await changeStatus(schoolId, "SUSPENDED", { actor: approver, reason: `${payload.category}: ${reason}` });
  if (payload.category === "Non-payment") await prisma.subscription.updateMany({ where: { schoolId }, data: { status: "EXPIRED" } });
});
onApproved("GO_LIVE_EXCEPTION", async ({ schoolId, approver, reason }) => {
  await prisma.school.update({ where: { id: schoolId }, data: { goLiveException: true } });
  const s = await prisma.school.findUnique({ where: { id: schoolId } });
  if (["REGISTERED", "PENDING_VERIFICATION"].includes(s.status)) await prisma.school.update({ where: { id: schoolId }, data: { status: "VERIFIED" } });
  await audit(approver, { action: "schools.go_live_exception", entity: "school", entityId: schoolId, schoolId, reason });
});
onApproved("SCHOOL_DELETE", async ({ schoolId, approver, reason, payload }) => {
  const s = await prisma.school.findUnique({ where: { id: schoolId } });
  if (s.status !== "ARCHIVED" || s.retentionUntil > new Date()) fail(409, "The retention period has not ended");
  if (!s.exportedAt && !payload.waiver) fail(409, "The school has not exported its data and there is no written waiver");
  await changeStatus(schoolId, "DELETED", { actor: approver, reason });
  await purge(schoolId);
});
onApproved("SCHOOL_IDENTITY", async ({ schoolId, approver, reason, payload }) => {
  const s = await prisma.school.findUnique({ where: { id: schoolId } });
  const data = { ...payload.changes };
  if (data.name && data.name !== s.name) data.previousNames = [...s.previousNames, s.name];
  await prisma.school.update({ where: { id: schoolId }, data });
  await audit(approver, { action: "schools.identity", entity: "school", entityId: schoolId, schoolId, before: Object.fromEntries(Object.keys(payload.changes).map((k) => [k, s[k]])), after: payload.changes, reason });
});
onApproved("IMPERSONATION", async ({ schoolId, actor, approver, reason, payload }) => {
  const row = await prisma.impersonation.create({ data: { schoolId, userId: actor.id, userName: actor.name, ticketId: payload.ticketId ?? null, reason } });
  await audit(approver, { action: "impersonation.approve", entity: "impersonation", entityId: row.id, schoolId, reason });
  return row;
});

module.exports = { changeStatus, completeStep, inviteSchoolUser, NEXT };
