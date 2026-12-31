const bcrypt = require("bcryptjs");
const crypto = require("node:crypto");
const prisma = require("../config/prisma");
const env = require("../config/env");
const { router } = require("../lib/http");
const { fail, sha256, randomToken, z, email, uuid } = require("../lib/util");
const { getSettings } = require("../lib/settings");
const { audit } = require("../lib/audit");
const { notify, later } = require("../lib/mail");
const { rateLimit, device } = require("../lib/auth");
const { COOKIE, cookieOptions, closedReason, authenticateSchool } = require("../lib/schoolAuth");
const { DUMMY, maskEmail, newCode, codeHash, checkPassword, readInvite, acceptInvite } = require("./auth");

// Sign-in for the School Admin app. It has its own accounts, sessions and cookie.
const r = router();

async function logEvent(req, user, emailValue, success, reason, newDevice = false) {
  await prisma.schoolLoginEvent.create({ data: { userId: user?.id, schoolId: user?.schoolId, email: emailValue.slice(0, 200), success, reason, newDevice, ip: req.ip, device: device(req) } });
  await audit({ id: user?.id, name: user?.name ?? emailValue.slice(0, 100), roles: user ? [user.role] : [], ip: req.ip, device: device(req) }, { action: success ? "school_auth.login" : "school_auth.login_failed", entity: "school_session", schoolId: user?.schoolId, reason, result: success ? "SUCCESS" : "FAILURE" });
}
const alert = (user, title, message) => later(notify("security_alert", user.email, { name: user.name, title, message }, { schoolId: user.schoolId }));
const emailCode = async (user, code) => notify("login_code", user.email, { name: user.name, code, minutes: (await getSettings()).security.codeMinutes }, { schoolId: user.schoolId });

r.get("/branding", async () => {
  const { branding } = await getSettings();
  return { platformName: branding.platformName, primaryColor: branding.primaryColor };
});

// Step 1: password.
r.post("/login", rateLimit(20, 10), async (req) => {
  const body = z.object({ email, password: z.string().min(1, "Enter your password").max(200) }).parse(req.body);
  const { security } = await getSettings();
  const user = await prisma.schoolUser.findUnique({ where: { email: body.email }, include: { school: true } });
  const correct = await bcrypt.compare(body.password, user?.passwordHash ?? DUMMY);
  const wrong = "Email or password is not correct";
  if (!user?.passwordHash) {
    await logEvent(req, user, body.email, false, user ? "Password not set yet" : "Unknown account");
    fail(401, wrong);
  }
  if (user.lockedAt) {
    await logEvent(req, user, body.email, false, "Account locked");
    fail(423, "This account is locked after too many wrong attempts. Reset your password to unlock it.");
  }
  if (!correct) {
    const { failedAttempts } = await prisma.schoolUser.update({ where: { id: user.id }, data: { failedAttempts: { increment: 1 } } });
    if (failedAttempts >= security.maxFailedLogins) {
      await prisma.schoolUser.update({ where: { id: user.id }, data: { lockedAt: new Date() } });
      alert(user, "Account locked", `Your account was locked after ${failedAttempts} wrong passwords. Use "Forgot password" to unlock it.`);
    }
    await logEvent(req, user, body.email, false, "Wrong password");
    fail(401, wrong);
  }
  if (user.status !== "ACTIVE") {
    await logEvent(req, user, body.email, false, "Account not active");
    fail(403, "This account is not active. Please contact support.");
  }
  const closed = closedReason(user.school);
  if (closed) {
    await logEvent(req, user, body.email, false, `School is ${user.school.status}`);
    fail(403, closed);
  }
  const recent = await prisma.schoolLoginChallenge.count({ where: { userId: user.id, createdAt: { gt: new Date(Date.now() - 15 * 60_000) } } });
  if (recent >= 8) fail(429, "Too many codes were sent. Please wait 15 minutes.");
  // Only the newest code works.
  await prisma.schoolLoginChallenge.updateMany({ where: { userId: user.id, consumedAt: null }, data: { consumedAt: new Date() } });
  const id = crypto.randomUUID();
  const code = newCode();
  await prisma.schoolLoginChallenge.create({ data: { id, userId: user.id, codeHash: codeHash(id, code), expiresAt: new Date(Date.now() + security.codeMinutes * 60_000) } });
  const sent = await emailCode(user, code);
  if (!sent && env.isProduction) fail(503, "We could not send your login code. Please try again.");
  return { challengeId: id, sentTo: maskEmail(user.email), emailed: sent, minutes: security.codeMinutes };
});

r.post("/resend", rateLimit(10, 10), async (req) => {
  const { challengeId } = z.object({ challengeId: uuid }).parse(req.body);
  const c = await prisma.schoolLoginChallenge.findUnique({ where: { id: challengeId }, include: { user: true } });
  if (!c || c.consumedAt) fail(400, "Please sign in again");
  if (c.sends >= 4) fail(429, "Too many codes were sent. Please sign in again later.");
  if (Date.now() - c.sentAt < 30_000) fail(429, "Please wait 30 seconds before asking for a new code");
  const { security } = await getSettings();
  const code = newCode();
  await prisma.schoolLoginChallenge.update({ where: { id: c.id }, data: { codeHash: codeHash(c.id, code), sends: { increment: 1 }, sentAt: new Date(), expiresAt: new Date(Date.now() + security.codeMinutes * 60_000) } });
  return { emailed: await emailCode(c.user, code) };
});

// Step 2: the code from the email.
r.post("/verify", rateLimit(30, 10), async (req, res) => {
  const body = z.object({ challengeId: uuid, code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code") }).parse(req.body);
  const { security } = await getSettings();
  // Counting the attempt before checking means parallel guesses cannot pass the limit.
  const counted = await prisma.schoolLoginChallenge.updateMany({ where: { id: body.challengeId, consumedAt: null, expiresAt: { gt: new Date() }, attempts: { lt: 5 } }, data: { attempts: { increment: 1 } } });
  if (!counted.count) fail(400, "This code has expired. Please sign in again.");
  const c = await prisma.schoolLoginChallenge.findUnique({ where: { id: body.challengeId }, include: { user: { include: { school: true } } } });
  const u = c.user;
  if (c.codeHash !== codeHash(c.id, body.code)) {
    await logEvent(req, u, u.email, false, "Wrong code");
    fail(401, c.attempts >= 5 ? "Too many wrong codes. Please sign in again." : "That code is not correct");
  }
  const used = await prisma.schoolLoginChallenge.updateMany({ where: { id: c.id, consumedAt: null }, data: { consumedAt: new Date() } });
  if (!used.count || u.status !== "ACTIVE" || u.lockedAt || closedReason(u.school)) fail(400, "Please sign in again");

  const known = await prisma.schoolLoginEvent.findFirst({ where: { userId: u.id, success: true, device: device(req), ip: req.ip } });
  const first = !(await prisma.schoolLoginEvent.count({ where: { userId: u.id, success: true } }));
  const token = randomToken();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + security.sessionHours * 3_600_000);
  await prisma.$transaction([
    prisma.schoolSession.create({ data: { userId: u.id, tokenHash: sha256(token), ip: req.ip, device: device(req), expiresAt } }),
    prisma.schoolUser.update({ where: { id: u.id }, data: { lastLoginAt: now, failedAttempts: 0 } }),
    // Super Admin reports use this to see which schools are active.
    prisma.schoolUsage.upsert({ where: { schoolId: u.schoolId }, create: { schoolId: u.schoolId, lastActiveAt: now }, update: { lastActiveAt: now } }),
  ]);
  await logEvent(req, u, u.email, true, "Password and email code", !known && !first);
  if (!known && !first) alert(u, "New device sign-in", `Your account was used on a new device or network (${req.ip}). If this was not you, reset your password now.`);
  res.cookie(COOKIE, token, { ...cookieOptions, expires: expiresAt });
});

r.get("/me", authenticateSchool, async (req) => {
  const { branding, maintenance } = await getSettings();
  const { user: u } = req.session;
  const s = req.school;
  return {
    user: { id: u.id, name: u.name, email: u.email, phone: u.phone, designation: u.designation, isOwner: u.isOwner },
    school: { name: s.name, code: s.code, city: s.city, status: s.status, graceEndsAt: s.graceEndsAt },
    modules: req.access.modules.filter((m) => m.available).map((m) => m.key),
    readOnly: req.access.readOnly,
    branding: { platformName: branding.platformName, primaryColor: branding.primaryColor },
    maintenance: { enabled: maintenance.enabled, mode: maintenance.mode, message: maintenance.message },
    demo: Boolean(env.DB_SCHEMA),
  };
});

r.post("/logout", authenticateSchool, async (req, res) => {
  await prisma.schoolSession.update({ where: { id: req.session.id }, data: { revokedAt: new Date() } });
  await audit(req.actor, { action: "school_auth.logout", entity: "school_session", entityId: req.session.id, schoolId: req.school.id });
  res.clearCookie(COOKIE, cookieOptions);
});

r.post("/change-password", authenticateSchool, rateLimit(10, 10), async (req) => {
  const body = z.object({ current: z.string().max(200), password: z.string().max(200) }).parse(req.body);
  const { security } = await getSettings();
  const { user } = req.session;
  if (!(await bcrypt.compare(body.current, user.passwordHash))) fail(400, "Your current password is not correct");
  checkPassword(body.password, security.minPassword);
  if (body.current === body.password) fail(400, "Choose a new password");
  await prisma.schoolUser.update({ where: { id: user.id }, data: { passwordHash: await bcrypt.hash(body.password, 12) } });
  await prisma.schoolSession.updateMany({ where: { userId: user.id, id: { not: req.session.id }, revokedAt: null }, data: { revokedAt: new Date() } });
  await audit(req.actor, { action: "school_auth.password_change", entity: "school_user", entityId: user.id, schoolId: user.schoolId });
  alert(user, "Password changed", "Your password was changed. If this was not you, reset it now.");
});

r.get("/sessions", authenticateSchool, async (req) => {
  const rows = await prisma.schoolSession.findMany({ where: { userId: req.actor.id, revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { lastSeenAt: "desc" } });
  return rows.map((s) => ({ id: s.id, ip: s.ip, device: s.device, lastSeenAt: s.lastSeenAt, current: s.id === req.session.id }));
});
r.delete("/sessions/:id", authenticateSchool, async (req) => {
  await prisma.schoolSession.updateMany({ where: { id: uuid.parse(req.params.id), userId: req.actor.id }, data: { revokedAt: new Date() } });
});

// The answer is the same whether or not the account exists.
r.post("/forgot", rateLimit(5, 15), async (req) => {
  const body = z.object({ email }).parse(req.body);
  const user = await prisma.schoolUser.findFirst({ where: { email: body.email, status: "ACTIVE" } });
  if (user) later(sendReset(user));
  return { message: "If this account exists, we sent a link to set a new password." };
});
async function sendReset(user) {
  const token = randomToken();
  await prisma.schoolUser.update({ where: { id: user.id }, data: { inviteTokenHash: sha256(token), inviteExpiresAt: new Date(Date.now() + 3_600_000) } });
  await notify("password_reset", user.email, { name: user.name, link: `${env.SCHOOL_WEB_URL}/set-password/${token}`, hours: 1 }, { schoolId: user.schoolId });
}

r.get("/invite/:token", rateLimit(30, 10), (req) => readInvite(req.params.token, "school"));
r.post("/invite/:token", rateLimit(10, 10), (req) => acceptInvite(req, "school"));

module.exports = { routes: r };
