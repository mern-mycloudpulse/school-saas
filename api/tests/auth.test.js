const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const h = require("./helper");
before(h.start); after(h.stop);

// Emails are switched off in tests, so the code is read from the console message.
async function login(email, password) {
  const lines = [];
  const log = console.log;
  console.log = (m) => lines.push(String(m));
  const r = await h.call("POST", "/auth/login", { email, password });
  console.log = log;
  return { r, code: lines.join("\n").match(/login code is (\d{6})/)?.[1] };
}
test("signing in needs the password and then the emailed code", async () => {
  const u = await h.user(["ADMIN"]);
  const { r, code } = await login(u.email, h.PASSWORD);
  h.ok(r);
  assert.equal(r.cookie, undefined, "the password alone must not sign in");
  const wrong = String((Number(code) + 1) % 1e6).padStart(6, "0");
  assert.equal((await h.call("POST", "/auth/verify", { challengeId: r.data.challengeId, code: wrong })).status, 401);
  const v = await h.call("POST", "/auth/verify", { challengeId: r.data.challengeId, code });
  h.ok(v);
  assert.equal(h.ok(await h.call("GET", "/auth/me", null, v.cookie)).user.email, u.email);
  assert.equal((await h.call("POST", "/auth/verify", { challengeId: r.data.challengeId, code })).status, 400, "a code works once");
  h.ok(await h.call("POST", "/auth/logout", {}, v.cookie));
  assert.equal((await h.call("GET", "/auth/me", null, v.cookie)).status, 401);
});
test("five wrong codes end the attempt", async () => {
  const u = await h.user(["ADMIN"]);
  const { r, code } = await login(u.email, h.PASSWORD);
  const wrong = String((Number(code) + 1) % 1e6).padStart(6, "0");
  for (let i = 0; i < 5; i++) await h.call("POST", "/auth/verify", { challengeId: r.data.challengeId, code: wrong });
  assert.equal((await h.call("POST", "/auth/verify", { challengeId: r.data.challengeId, code })).status, 400);
});
test("the account locks after repeated wrong passwords", async () => {
  const u = await h.user(["ADMIN"]);
  for (let i = 0; i < 5; i++) assert.equal((await login(u.email, "wrong")).r.status, 401);
  assert.equal((await login(u.email, h.PASSWORD)).r.status, 423);
});
test("access rules for team members", async () => {
  const [owner, admin, support, finance] = await Promise.all([h.user(["OWNER"]), h.user(["ADMIN"]), h.user(["SUPPORT"], { scope: "ASSIGNED" }), h.user(["FINANCE"])]);
  assert.equal((await support.get("/users")).status, 403);
  assert.equal((await support.get("/invoices/00000000-0000-4000-8000-000000000000")).status, 403);
  assert.equal((await support.get("/reports/revenue")).status, 403);
  const dash = h.ok(await support.get("/dashboard"));
  assert.equal(dash.revenue, undefined, "support never sees revenue");
  assert.equal((await admin.post("/users", { name: "X", email: `${h.unique()}@t.test`, phone: "9812345678", roles: ["OWNER"], scope: "ALL" })).status, 403);
  const change = h.ok(await admin.post(`/users/${support.id}/access`, { roles: ["AUDITOR"], scope: "ALL", reason: "Moving to audit work" }));
  assert.equal(change.approved, false, "role changes wait for the Owner");
  assert.equal((await admin.post(`/approvals/${change.approvalId}/decide`, { approve: true })).status, 403);
  h.ok(await owner.post(`/approvals/${change.approvalId}/decide`, { approve: true }));
  assert.deepEqual((await h.prisma.platformUser.findUnique({ where: { id: support.id } })).roles, ["AUDITOR"]);
  h.ok(await admin.post(`/users/${finance.id}/deactivate`, { reason: "Left the company" }));
  assert.equal((await finance.get("/auth/me")).status, 401, "sessions end at once");
});
test("the audit log cannot be changed, even in the database", async () => {
  const row = await h.prisma.auditLog.findFirst();
  await assert.rejects(h.prisma.auditLog.update({ where: { id: row.id }, data: { action: "x" } }));
  await assert.rejects(h.prisma.auditLog.delete({ where: { id: row.id } }));
});
