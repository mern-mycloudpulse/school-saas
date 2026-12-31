const prisma = require("../config/prisma");
const env = require("../config/env");
const { fail, sha256 } = require("./util");
const { getSettings } = require("./settings");
const { device } = require("./auth");
const { computeAccess, accessInclude } = require("../services/modules");

// The path keeps this cookie away from the Super Admin routes.
const COOKIE = env.DB_SCHEMA === "demo" ? "school_demo_session" : "school_session";
const cookieOptions = { httpOnly: true, sameSite: "strict", secure: env.isProduction, path: "/api/school" };

const OPEN = ["TRIAL", "ACTIVE", "GRACE", "SUSPENDED"];
/** Says why a school cannot be opened, or nothing when it can. */
function closedReason(school) {
  if (OPEN.includes(school.status)) return null;
  if (["REGISTERED", "PENDING_VERIFICATION", "VERIFIED"].includes(school.status)) return "Your school is not open yet. We will email you when it is approved and a plan is set.";
  return "This school account is closed. Please contact support.";
}

/** Loads the signed-in School Admin. Everything after this works only on req.school. */
async function authenticateSchool(req, res, next) {
  const token = (req.headers.cookie ?? "").split(";").map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  if (!token) fail(401, "Please sign in");
  const session = await prisma.schoolSession.findUnique({ where: { tokenHash: sha256(token) }, include: { user: { include: { school: { include: accessInclude } } } } });
  const { security } = await getSettings();
  const now = new Date();
  const u = session?.user;
  const idle = session && now - session.lastSeenAt > security.idleMinutes * 60_000;
  const closed = u && closedReason(u.school);
  if (!session || session.revokedAt || session.expiresAt < now || idle || u.status !== "ACTIVE" || closed) {
    res.clearCookie(COOKIE, cookieOptions);
    fail(401, closed || (idle ? "You were signed out because the session was idle" : "Please sign in again"));
  }
  if (now - session.lastSeenAt > 60_000) await prisma.schoolSession.updateMany({ where: { id: session.id }, data: { lastSeenAt: now } });
  const access = computeAccess(u.school, await prisma.erpModule.findMany({ orderBy: { sort: "asc" } }));
  req.session = session;
  req.school = u.school;
  req.access = access;
  req.actor = { id: u.id, name: u.name, email: u.email, roles: [u.role], ip: req.ip, device: device(req) };
  next();
}

/** Stops changes while the school is view-only or the platform is under maintenance. */
async function schoolGate(req, res, next) {
  const { maintenance } = await getSettings();
  const change = !["GET", "HEAD"].includes(req.method);
  if (maintenance.enabled && (maintenance.mode === "DOWNTIME" || change)) fail(503, maintenance.message || "The platform is under maintenance. Please try again later.");
  if (change && req.access.readOnly) fail(403, "Your school can only view data right now. Please contact support to restore full access.");
  next();
}

module.exports = { COOKIE, cookieOptions, closedReason, authenticateSchool, schoolGate };
