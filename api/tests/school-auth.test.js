const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const h = require("./helper");
const { sha256 } = require("../src/lib/util");
before(h.start); after(h.stop);

const at = "/school/auth";
async function make(status = "ACTIVE", extra = {}) {
  const id = h.unique();
  const school = await h.prisma.school.create({ data: { code: `T${id}`, subdomain: `t-${id}`, name: `School ${id}`, type: "K-12", board: "CBSE", address: "1 Main Road", city: "Jaipur", state: "Rajasthan", phone: "9812345678", email: `${id}@school.test`, status } });
  const user = await h.prisma.schoolUser.create({ data: { schoolId: school.id, name: "Asha", email: `${id}@admin.test`, phone: `p${id}`, status: "ACTIVE", isOwner: true, passwordHash: await bcrypt.hash(h.PASSWORD, 4), ...extra } });
  return { school, user };
}
// Emails are off in tests, so codes and links are read from the console message for that address.
async function heard(address, pattern, work) {
  const lines = [];
  const log = console.log;
  console.log = (m) => lines.push(String(m));
  try {
    const r = await work();
    const find = () => lines.find((l) => l.includes(address) && pattern.test(l))?.match(pattern)[1];
    for (let i = 0; i < 40 && r.status === 200 && !find(); i++) await new Promise((done) => setTimeout(done, 100));
    return { r, value: find() };
  } finally { console.log = log; }
}
const password = (user, value = h.PASSWORD) => heard(user.email, /login code is (\d{6})/, () => h.call("POST", `${at}/login`, { email: user.email, password: value }));
async function signIn(user, value) {
  const { r, value: code } = await password(user, value);
  h.ok(r);
  const v = await h.call("POST", `${at}/verify`, { challengeId: r.data.challengeId, code });
  h.ok(v);
  return v.cookie;
}

test("a School Admin signs in with a password and then the code, and signs out", async () => {
  const { user, school } = await make();
  const { r, value: code } = await password(user);
  assert.equal(h.ok(r) && r.cookie, undefined, "the password alone must not sign in");
  const wrong = String((Number(code) + 1) % 1e6).padStart(6, "0");
  assert.equal((await h.call("POST", `${at}/verify`, { challengeId: r.data.challengeId, code: wrong })).status, 401);
  const v = await h.call("POST", `${at}/verify`, { challengeId: r.data.challengeId, code });
  h.ok(v);
  const me = h.ok(await h.call("GET", `${at}/me`, null, v.cookie));
  assert.equal(me.school.code, school.code);
  assert.ok(me.modules.includes("student"));
  assert.ok(!me.modules.includes("hostel"), "modules outside the plan are not listed");
  assert.equal(JSON.stringify(me).includes("passwordHash"), false);
  assert.equal((await h.call("POST", `${at}/verify`, { challengeId: r.data.challengeId, code })).status, 400, "a code works once");
  h.ok(await h.call("POST", `${at}/logout`, {}, v.cookie));
  assert.equal((await h.call("GET", `${at}/me`, null, v.cookie)).status, 401);
});

test("the two panels never accept each other's accounts or sessions", async () => {
  const { user } = await make();
  const cookie = await signIn(user);
  const token = cookie.split("=")[1];
  assert.equal((await h.call("GET", "/schools", null, cookie)).status, 401);
  assert.equal((await h.call("GET", "/schools", null, `sa_session=${token}`)).status, 401);
  assert.equal((await h.call("POST", "/auth/login", { email: user.email, password: h.PASSWORD })).status, 401);
  const team = await h.user(["OWNER"]);
  assert.equal((await team.get(`${at}/me`)).status, 401);
  assert.equal((await h.call("POST", `${at}/login`, { email: team.email, password: h.PASSWORD })).status, 401);
  const from = (origin, path) => h.call("POST", path, { email: "nobody@admin.test" }, null, { origin });
  assert.equal((await from("http://localhost:5174", `${at}/forgot`)).status, 403);
  assert.equal((await from("http://localhost:5173", "/auth/forgot")).status, 403);
  assert.equal((await from("http://localhost:5173", `${at}/forgot`)).status, 200);
  assert.equal((await from("http://192.168.1.20:5173", `${at}/forgot`)).status, 200, "a phone on the same network");
  assert.equal((await from("http://192.168.1.20:5174", `${at}/forgot`)).status, 403);
  assert.equal((await from("http://8.8.8.8:5173", `${at}/forgot`)).status, 403);
  assert.equal((await from("http://192.168.1.20.evil.test:5173", `${at}/forgot`)).status, 403);
});

test("school status decides who gets in", async () => {
  for (const status of ["VERIFIED", "CANCELLED"]) {
    const { user } = await make(status);
    assert.equal((await password(user)).r.status, 403, status);
    assert.equal((await password(user, "wrong")).r.status, 401, "the school's status is only told after the right password");
  }
  const { user, school } = await make("SUSPENDED");
  const cookie = await signIn(user);
  assert.equal(h.ok(await h.call("GET", `${at}/me`, null, cookie)).readOnly, true);
  assert.equal((await h.call("POST", "/school/anything", {}, cookie)).status, 403, "a suspended school cannot change data");
  await h.prisma.school.update({ where: { id: school.id }, data: { status: "CANCELLED" } });
  assert.equal((await h.call("GET", `${at}/me`, null, cookie)).status, 401, "closing a school ends its sessions");
});

test("five wrong passwords lock the account, and a reset link unlocks it", async () => {
  const { user } = await make();
  const old = await signIn(user);
  for (let i = 0; i < 5; i++) assert.equal((await password(user, "wrong")).r.status, 401);
  assert.equal((await password(user)).r.status, 423);
  const { value: token } = await heard(user.email, /localhost:5173\/set-password\/([\w-]+)/, () => h.call("POST", `${at}/forgot`, { email: user.email }));
  assert.ok(token, "the link opens the School Admin app");
  assert.equal(h.ok(await h.call("GET", `${at}/invite/${token}`)).email, user.email);
  assert.equal((await h.call("POST", `${at}/invite/${token}`, { password: "short" })).status, 400);
  h.ok(await h.call("POST", `${at}/invite/${token}`, { password: "Brand-new-pass-7" }));
  assert.equal((await h.call("POST", `${at}/invite/${token}`, { password: "Brand-new-pass-8" })).status, 404, "a link works once");
  assert.equal((await h.call("GET", `${at}/me`, null, old)).status, 401, "a reset signs out every device");
  await signIn(user, "Brand-new-pass-7");
});

test("changing the password and ending a device", async () => {
  const { user } = await make();
  const [a, b, c] = [await signIn(user), await signIn(user), await signIn(user)];
  const rows = h.ok(await h.call("GET", `${at}/sessions`, null, a));
  assert.equal(rows.length, 3);
  const other = await make();
  const stranger = await signIn(other.user);
  const mine = rows.find((s) => s.current);
  h.ok(await h.call("DELETE", `${at}/sessions/${mine.id}`, null, stranger));
  h.ok(await h.call("GET", `${at}/me`, null, a), 200);
  const { id } = await h.prisma.schoolSession.findUnique({ where: { tokenHash: sha256(b.split("=")[1]) } });
  h.ok(await h.call("DELETE", `${at}/sessions/${id}`, null, a));
  assert.equal((await h.call("GET", `${at}/me`, null, b)).status, 401);
  assert.equal((await h.call("POST", `${at}/change-password`, { current: "wrong", password: "Another-pass-9" }, a)).status, 400);
  h.ok(await h.call("POST", `${at}/change-password`, { current: h.PASSWORD, password: "Another-pass-9" }, a));
  h.ok(await h.call("GET", `${at}/me`, null, a));
  assert.equal((await h.call("GET", `${at}/me`, null, c)).status, 401);
  await h.prisma.schoolUser.update({ where: { id: user.id }, data: { status: "DEACTIVATED" } });
  assert.equal((await h.call("GET", `${at}/me`, null, a)).status, 401, "a deactivated admin is out at once");
});

test("the invite from Super Admin opens the School Admin app", async () => {
  const admin = await h.user(["ADMIN"]);
  const body = h.schoolBody();
  const { r, value: token } = await heard(body.admin.email, /localhost:5173\/set-password\/([\w-]+)/, async () => {
    const s = h.ok(await admin.post("/schools", body));
    const { users } = h.ok(await admin.get(`/schools/${s.id}`));
    return admin.post(`/schools/${s.id}/admins/${users[0].id}/invite`, {});
  });
  h.ok(r);
  assert.equal(h.ok(await h.call("POST", `${at}/invite/${token}`, { password: "First-password-1" })).kind, "school");
});
