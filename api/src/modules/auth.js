const bcrypt = require("bcryptjs");
const crypto = require("node:crypto");
const prisma = require("../config/prisma");
const env = require("../config/env");
const { router } = require("../lib/http");
const { fail, sha256, randomToken, z, email, uuid, addDays } = require("../lib/util");
const { getSettings } = require("../lib/settings");
const { audit } = require("../lib/audit");
const { notify, later } = require("../lib/mail");
const { completeStep } = require("../services/schools");
const { COOKIE, cookieOptions, authenticate, rateLimit, device } = require("../lib/auth");

const r = router();
const DUMMY = bcrypt.hashSync("not a real password", 12);
const maskEmail = (e) => e.replace(/^(.).*(@.*)$/, "$1•••$2");
const newCode = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
const codeHash = (id, code) => sha256(`${id}:${code}`);

const checkPassword = (password, min) => {
  if (password.length < min) fail(400, `Use at least ${min} characters`);
  if (Buffer.byteLength(password) > 72) fail(400, "Use at most 72 characters");
  if (!/[a-z]/i.test(password) || !/\d/.test(password)) fail(400, "Use letters and at least one number");
};

async function logEvent(req, user, emailValue, success, reason, newDevice = false) {
  await prisma.loginEvent.create({ data: { userId: user?.id, email: emailValue.slice(0, 200), success, reason, newDevice, ip: req.ip, device: device(req) } });
  await audit({ id: user?.id, name: user?.name ?? emailValue.slice(0, 100), roles: user?.roles ?? [], ip: req.ip, device: device(req) }, { action: success ? "auth.login" : "auth.login_failed", entity: "session", reason, result: success ? "SUCCESS" : "FAILURE" });
}

async function sendCode(user, challengeId, code) {
  const { security } = await getSettings();
  return notify("login_code", user.email, { name: user.name, code, minutes: security.codeMinutes });
}

// Step 1: password.
r.post("/login", rateLimit(20, 10), async (req) => {
  const body = z.object({ email, password: z.string().min(1, "Enter your password").max(200) }).parse(req.body);
  const { security } = await getSettings();
  const user = await prisma.platformUser.findUnique({ where: { email: body.email } });
  const correct = await bcrypt.compare(body.password, user?.passwordHash ?? DUMMY);
  const wrong = "Email or password is not correct";
  if (!user || !user.passwordHash) {
    await logEvent(req, null, body.email, false, "Unknown account");
    fail(401, wrong);
  }
  if (user.lockedAt) {
    await logEvent(req, user, body.email, false, "Account locked");
    fail(423, "This account is locked after too many wrong attempts. Reset your password to unlock it.");
  }
  if (!correct) {
    const { failedAttempts } = await prisma.platformUser.update({ where: { id: user.id }, data: { failedAttempts: { increment: 1 } } });
    if (failedAttempts >= security.maxFailedLogins) {
      await prisma.platformUser.update({ where: { id: user.id }, data: { lockedAt: new Date() } });
      later(notify("security_alert", user.email, { name: user.name, title: "Account locked", message: `Your account was locked after ${failedAttempts} wrong passwords. Use "Forgot password" to unlock it.` }));
    }
    await logEvent(req, user, body.email, false, "Wrong password");
    fail(401, wrong);
  }
  if (user.status !== "ACTIVE" || (user.accessUntil && user.accessUntil < new Date())) {
    await logEvent(req, user, body.email, false, "Account not active");
    fail(403, "This account is not active. Ask your administrator.");
  }
  const recent = await prisma.loginChallenge.count({ where: { userId: user.id, createdAt: { gt: new Date(Date.now() - 15 * 60_000) } } });
  if (recent >= 8) fail(429, "Too many codes were sent. Please wait 15 minutes.");
  // Only the newest code works.
  await prisma.loginChallenge.updateMany({ where: { userId: user.id, consumedAt: null }, data: { consumedAt: new Date() } });
  const id = crypto.randomUUID();
  const code = newCode();
  await prisma.loginChallenge.create({ data: { id, userId: user.id, codeHash: codeHash(id, code), expiresAt: new Date(Date.now() + security.codeMinutes * 60_000) } });
  const sent = await sendCode(user, id, code);
  if (!sent && env.isProduction) fail(503, "We could not send your login code. Please try again.");
  return { challengeId: id, sentTo: maskEmail(user.email), emailed: sent, minutes: security.codeMinutes };
});

r.post("/resend", rateLimit(10, 10), async (req) => {
  const { challengeId } = z.object({ challengeId: uuid }).parse(req.body);
  const c = await prisma.loginChallenge.findUnique({ where: { id: challengeId }, include: { user: true } });
  if (!c || c.consumedAt) fail(400, "Please sign in again");
  if (c.sends >= 4) fail(429, "Too many codes were sent. Please sign in again later.");
  if (Date.now() - c.sentAt < 30_000) fail(429, "Please wait 30 seconds before asking for a new code");
  const { security } = await getSettings();
  const code = newCode();
  await prisma.loginChallenge.update({ where: { id: c.id }, data: { codeHash: codeHash(c.id, code), sends: { increment: 1 }, sentAt: new Date(), expiresAt: new Date(Date.now() + security.codeMinutes * 60_000) } });
  return { emailed: await sendCode(c.user, c.id, code) };
});

// Step 2: the code from the email.
r.post("/verify", rateLimit(30, 10), async (req, res) => {
  const body = z.object({ challengeId: uuid, code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code") }).parse(req.body);
  const { security } = await getSettings();
  // Counting the attempt before checking means parallel guesses cannot pass the limit.
  const counted = await prisma.loginChallenge.updateMany({ where: { id: body.challengeId, consumedAt: null, expiresAt: { gt: new Date() }, attempts: { lt: 5 } }, data: { attempts: { increment: 1 } } });
  if (!counted.count) fail(400, "This code has expired. Please sign in again.");
  const c = await prisma.loginChallenge.findUnique({ where: { id: body.challengeId }, include: { user: true } });
  if (c.codeHash !== codeHash(c.id, body.code)) {
    await logEvent(req, c.user, c.user.email, false, "Wrong code");
    fail(401, c.attempts >= 5 ? "Too many wrong codes. Please sign in again." : "That code is not correct");
  }
  const used = await prisma.loginChallenge.updateMany({ where: { id: c.id, consumedAt: null }, data: { consumedAt: new Date() } });
  if (!used.count || c.user.status !== "ACTIVE" || c.user.lockedAt) fail(400, "Please sign in again");

  const known = await prisma.loginEvent.findFirst({ where: { userId: c.userId, success: true, device: device(req), ip: req.ip } });
  const first = !(await prisma.loginEvent.count({ where: { userId: c.userId, success: true } }));
  const token = randomToken();
  const expiresAt = new Date(Date.now() + security.sessionHours * 3_600_000);
  await prisma.session.create({ data: { userId: c.userId, tokenHash: sha256(token), ip: req.ip, device: device(req), expiresAt, reauthAt: new Date() } });
  await prisma.platformUser.update({ where: { id: c.userId }, data: { lastLoginAt: new Date(), failedAttempts: 0 } });
  await logEvent(req, c.user, c.user.email, true, "Password and email code", !known && !first);
  if (!known && !first) later(notify("security_alert", c.user.email, { name: c.user.name, title: "New device sign-in", message: `Your account was used on a new device or network (${req.ip}). If this was not you, reset your password now.` }));
  res.cookie(COOKIE, token, { ...cookieOptions, expires: expiresAt });
  return { ok: true };
});

r.get("/me", authenticate, async (req) => {
  const { branding, maintenance } = await getSettings();
  const u = req.session.user;
  return {
    user: { id: u.id, name: u.name, email: u.email, phone: u.phone, roles: u.roles, scope: u.scope },
    permissions: [...req.actor.permissions],
    branding, maintenance, demo: Boolean(env.DB_SCHEMA), emailReady: env.hasSmtp, razorpayReady: env.hasRazorpay,
  };
});

r.post("/logout", authenticate, async (req, res) => {
  await prisma.session.update({ where: { id: req.session.id }, data: { revokedAt: new Date() } });
  await audit(req.actor, { action: "auth.logout", entity: "session", entityId: req.session.id });
  res.clearCookie(COOKIE, cookieOptions);
});

r.post("/reauth", authenticate, rateLimit(10, 10), async (req) => {
  const { password } = z.object({ password: z.string().min(1, "Enter your password") }).parse(req.body);
  if (!(await bcrypt.compare(password, req.session.user.passwordHash))) {
    await audit(req.actor, { action: "auth.reauth", entity: "session", result: "FAILURE" });
    fail(400, "That password is not correct");
  }
  await prisma.session.update({ where: { id: req.session.id }, data: { reauthAt: new Date() } });
});

r.post("/change-password", authenticate, rateLimit(10, 10), async (req) => {
  const body = z.object({ current: z.string(), password: z.string() }).parse(req.body);
  const { security } = await getSettings();
  const user = req.session.user;
  if (!(await bcrypt.compare(body.current, user.passwordHash))) fail(400, "Your current password is not correct");
  checkPassword(body.password, security.minPassword);
  if (body.current === body.password) fail(400, "Choose a new password");
  await prisma.platformUser.update({ where: { id: user.id }, data: { passwordHash: await bcrypt.hash(body.password, 12) } });
  await prisma.session.updateMany({ where: { userId: user.id, id: { not: req.session.id }, revokedAt: null }, data: { revokedAt: new Date() } });
  await audit(req.actor, { action: "auth.password_change", entity: "user", entityId: user.id });
  later(notify("security_alert", user.email, { name: user.name, title: "Password changed", message: "Your password was changed. If this was not you, reset it now." }));
});

r.get("/sessions", authenticate, async (req) => {
  const rows = await prisma.session.findMany({ where: { userId: req.actor.id, revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { lastSeenAt: "desc" } });
  return rows.map((s) => ({ id: s.id, ip: s.ip, device: s.device, lastSeenAt: s.lastSeenAt, createdAt: s.createdAt, current: s.id === req.session.id }));
});
r.delete("/sessions/:id", authenticate, async (req) => {
  await prisma.session.updateMany({ where: { id: uuid.parse(req.params.id), userId: req.actor.id }, data: { revokedAt: new Date() } });
});

// The answer is the same whether or not the account exists.
r.post("/forgot", rateLimit(5, 15), async (req) => {
  const body = z.object({ email }).parse(req.body);
  const user = await prisma.platformUser.findFirst({ where: { email: body.email, status: "ACTIVE" } });
  if (user) later(sendPasswordLink(user, "password_reset"));
  return { message: "If this account exists, we sent a link to set a new password." };
});

async function sendPasswordLink(user, template) {
  const { security } = await getSettings();
  const hours = template === "password_reset" ? 1 : security.inviteHours;
  const token = randomToken();
  await prisma.platformUser.update({ where: { id: user.id }, data: { inviteTokenHash: sha256(token), inviteExpiresAt: new Date(Date.now() + hours * 3_600_000) } });
  const link = `${env.WEB_URL}/set-password/${token}`;
  const emailed = await notify(template, user.email, { name: user.name, link, hours });
  return { emailed, link: emailed ? undefined : link };
}

// One set-password page serves both team members and School Admins.
async function findInvite(token, only) {
  const where = { inviteTokenHash: sha256(String(token)), inviteExpiresAt: { gt: new Date() }, status: { not: "DEACTIVATED" } };
  const user = only === "school" ? null : await prisma.platformUser.findFirst({ where });
  if (user) return { kind: "platform", user };
  const schoolUser = await prisma.schoolUser.findFirst({ where, include: { school: true } });
  if (schoolUser) return { kind: "school", user: schoolUser };
  return fail(404, "This link has expired or was already used. Ask for a new one.");
}
async function readInvite(token, only) {
  const { kind, user } = await findInvite(token, only);
  const { security, branding } = await getSettings();
  return { kind, name: user.name, email: user.email, school: user.school?.name, minPassword: security.minPassword, platformName: branding.platformName };
}
async function acceptInvite(req, only) {
  const { password } = z.object({ password: z.string() }).parse(req.body);
  const { security } = await getSettings();
  const { kind, user } = await findInvite(req.params.token, only);
  checkPassword(password, security.minPassword);
  const table = kind === "platform" ? prisma.platformUser : prisma.schoolUser;
  if (user.passwordHash && (await bcrypt.compare(password, user.passwordHash))) fail(400, "Choose a password you have not used before");
  const data = { passwordHash: await bcrypt.hash(password, 12), status: "ACTIVE", inviteTokenHash: null, inviteExpiresAt: null, failedAttempts: 0, lockedAt: null };
  const done = await table.updateMany({ where: { id: user.id, inviteTokenHash: sha256(req.params.token) }, data });
  if (!done.count) fail(409, "This link was already used");
  const sessions = kind === "platform" ? prisma.session : prisma.schoolSession;
  await sessions.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
  if (kind === "school") await completeStep(user.schoolId, "admin", { name: user.name });
  await audit({ id: kind === "platform" ? user.id : null, name: user.name, roles: user.roles ?? ["SCHOOL_ADMIN"], ip: req.ip, device: device(req) }, { action: "auth.set_password", entity: kind === "platform" ? "user" : "school_user", entityId: user.id, schoolId: user.schoolId });
  return { kind, signIn: kind === "school" ? env.SCHOOL_WEB_URL : undefined };
}
r.get("/invite/:token", rateLimit(30, 10), (req) => readInvite(req.params.token));
r.post("/invite/:token", rateLimit(10, 10), (req) => acceptInvite(req));

module.exports = { routes: r, sendPasswordLink, DUMMY, maskEmail, newCode, codeHash, checkPassword, readInvite, acceptInvite };
