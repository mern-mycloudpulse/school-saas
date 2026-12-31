const prisma = require("../config/prisma");
const env = require("../config/env");
const { fail, sha256, AppError } = require("./util");
const { getSettings } = require("./settings");
const { audit } = require("./audit");

// Browsers share cookies between ports, so the sample copy needs its own name.
const COOKIE = env.DB_SCHEMA === "demo" ? "sa_demo_session" : "sa_session";
const cookieOptions = { httpOnly: true, sameSite: "strict", secure: env.isProduction, path: "/api" };

function readCookie(req) {
  const part = (req.headers.cookie ?? "").split(";").map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`));
  return part?.slice(COOKIE.length + 1);
}
const device = (req) => String(req.headers["user-agent"] ?? "Unknown").slice(0, 200);

// Roles rarely change, so they are kept for 15 seconds to save a database trip per request.
let roleCache = { at: 0, map: new Map() };
async function permissionsOf(keys) {
  if (Date.now() - roleCache.at > 15_000) roleCache = { map: new Map((await prisma.role.findMany()).map((x) => [x.key, x.permissions])), at: Date.now() };
  return new Set(keys.flatMap((k) => roleCache.map.get(k) ?? []));
}

/** Loads the signed-in person. The session is read from the database on every request, so ending it works at once. */
async function authenticate(req, res, next) {
  const token = readCookie(req);
  if (!token) fail(401, "Please sign in");
  const session = await prisma.session.findUnique({ where: { tokenHash: sha256(token) }, include: { user: { include: { assignments: true } } } });
  const { security } = await getSettings();
  const now = new Date();
  const u = session?.user;
  const idle = session && now - session.lastSeenAt > security.idleMinutes * 60_000;
  if (!session || session.revokedAt || session.expiresAt < now || idle || u.status !== "ACTIVE" || (u.accessUntil && u.accessUntil < now)) {
    res.clearCookie(COOKIE, cookieOptions);
    fail(401, idle ? "You were signed out because the session was idle" : "Please sign in again");
  }
  if (security.ipAllowList.length && !security.ipAllowList.includes(req.ip)) fail(403, "Your network is not on the allowed list");
  if (now - session.lastSeenAt > 60_000) await prisma.session.updateMany({ where: { id: session.id }, data: { lastSeenAt: now } });

  const permissions = await permissionsOf(u.roles);
  req.session = session;
  req.actor = { id: u.id, name: u.name, email: u.email, roles: u.roles, ip: req.ip, device: device(req), permissions, can: (p) => permissions.has(p) };
  // A person with a limited scope only ever sees these schools.
  req.schoolScope = {};
  if (u.scope === "ASSIGNED") {
    const ids = u.assignments.filter((a) => !a.until || a.until > now).map((a) => a.schoolId);
    req.schoolScope = { OR: [{ id: { in: ids } }, { state: { in: u.scopeStates } }] };
  }
  next();
}

/** Allows the request when the person has at least one of the permissions. */
const allow = (...permissions) => async (req, res, next) => {
  if (permissions.some((p) => req.actor.can(p))) return next();
  await audit(req.actor, { action: "access.denied", entity: "screen", entityId: `${req.method} ${req.baseUrl}${req.path}`.slice(0, 200), result: "BLOCKED" });
  throw new AppError(403, "You do not have access to this");
};

/** High-risk actions need the password again within the last few minutes. */
async function fresh(req, res, next) {
  const { security } = await getSettings();
  if (!req.session.reauthAt || Date.now() - req.session.reauthAt > security.reauthMinutes * 60_000) fail(403, "Please confirm your password", "REAUTH");
  next();
}

/** Finds a school the person may open, or refuses and records the attempt. */
async function schoolFor(req, id, include) {
  const school = await prisma.school.findFirst({ where: { AND: [{ id }, req.schoolScope] }, include });
  if (school) return school;
  if (await prisma.school.count({ where: { id } })) {
    await audit(req.actor, { action: "schools.open", entity: "school", entityId: id, schoolId: id, result: "BLOCKED" });
    fail(403, "This school is not assigned to you");
  }
  return fail(404, "School not found");
}

// Small in-memory limit for public endpoints. Accounts are also locked in the database.
const hits = new Map();
const rateLimit = (max, minutes) => (req, res, next) => {
  const key = `${req.ip}:${req.baseUrl}${req.route?.path ?? req.path}`;
  const now = Date.now();
  const entry = hits.get(key);
  if (!entry || entry.until < now) hits.set(key, { count: 1, until: now + minutes * 60_000 });
  else if (++entry.count > max) fail(429, "Too many attempts. Please wait a few minutes and try again.");
  if (hits.size > 5000) for (const [k, v] of hits) if (v.until < now) hits.delete(k);
  next();
};

module.exports = { COOKIE, cookieOptions, authenticate, allow, fresh, schoolFor, rateLimit, device };
