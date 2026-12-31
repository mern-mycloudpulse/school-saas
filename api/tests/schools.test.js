const { describe, test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const h = require("./helper");
before(h.start); after(h.stop);

// These flows use their own schools and people, so they can run side by side.
describe("schools", { concurrency: 4 }, () => {
test("school registration, verification and trial", async () => {
  const [admin, support, plans] = await Promise.all([h.user(["ADMIN"]), h.user(["SUPPORT"], { scope: "ASSIGNED" }), h.plans()]);
  const body = h.schoolBody();
  const s = h.ok(await admin.post("/schools", body));
  assert.match(s.code, /^SCH\d+$/);
  assert.equal(h.ok(await admin.post("/schools", { ...h.schoolBody(), name: body.name, city: body.city })).duplicate, true);
  assert.equal((await admin.post(`/subscriptions/${s.id}/trial`, { planId: plans.standard })).status, 409, "no trial before verification");
  assert.equal((await admin.post(`/schools/${s.id}/verify`, { approve: true })).status, 409, "documents are needed");
  assert.equal((await admin.post(`/schools/${s.id}/documents?type=Other&name=x.pdf`, Buffer.from("<script>"))).status, 400);
  assert.equal((await support.get(`/schools/${s.id}`)).status, 403, "unassigned schools are blocked");
  assert.equal(await h.prisma.auditLog.count({ where: { userId: support.id, result: "BLOCKED" } }), 1);

  const id = await h.verifiedSchool(admin);
  h.ok(await admin.post(`/subscriptions/${id}/trial`, { planId: plans.standard }));
  const live = h.ok(await admin.get(`/schools/${id}`));
  assert.equal(live.status, "TRIAL");
  assert.equal(live.access.modules.find((m) => m.key === "timetable").available, true);
  assert.equal(live.access.modules.find((m) => m.key === "transport").available, false);
  assert.equal((await admin.post(`/subscriptions/${id}/trial`, { planId: plans.starter })).status, 409, "one trial per school");
});
test("the School Admin sets a password from a one-time link", async () => {
  const admin = await h.user(["ADMIN"]);
  const s = h.ok(await admin.post("/schools", h.schoolBody()));
  const person = h.ok(await admin.get(`/schools/${s.id}`)).users[0];
  const { link } = h.ok(await admin.post(`/schools/${s.id}/admins/${person.id}/invite`));
  const token = link.split("/").pop();
  assert.equal(h.ok(await h.call("GET", `/auth/invite/${token}`)).kind, "school");
  assert.equal((await h.call("POST", `/auth/invite/${token}`, { password: "short" })).status, 400);
  h.ok(await h.call("POST", `/auth/invite/${token}`, { password: "Long-enough-99" }));
  assert.equal((await h.call("POST", `/auth/invite/${token}`, { password: "Long-enough-98" })).status, 404);
  assert.equal((await h.call("POST", "/auth/login", { email: person.email, password: "Long-enough-99" })).status, 401, "school accounts cannot enter this panel");
  assert.equal((await admin.post(`/schools/${s.id}/admins/${person.id}/deactivate`, { reason: "Testing last admin" })).status, 409);
});
test("support view needs approval and is time-limited", async () => {
  const [admin, support] = await Promise.all([h.user(["ADMIN"]), h.user(["SUPPORT"])]);
  const s = h.ok(await admin.post("/schools", h.schoolBody()));
  const ask = h.ok(await support.post(`/schools/${s.id}/impersonate`, { reason: "Checking a wrong menu" }));
  assert.equal(h.ok(await support.get("/impersonations")).length, 0);
  h.ok(await admin.post(`/approvals/${ask.approvalId}/decide`, { approve: true }));
  const [view] = h.ok(await support.get("/impersonations"));
  assert.equal((await support.get(`/impersonations/${view.id}/view`)).status, 403);
  h.ok(await support.post(`/impersonations/${view.id}/start`));
  h.ok(await support.get(`/impersonations/${view.id}/view?screen=modules`));
  await h.prisma.impersonation.update({ where: { id: view.id }, data: { expiresAt: new Date(0) } });
  assert.equal((await support.get(`/impersonations/${view.id}/view`)).status, 403);
});
test("deletion needs retention, a second person and the Owner", async () => {
  const [owner, owner2, admin] = await Promise.all([h.user(["OWNER"]), h.user(["OWNER"]), h.user(["ADMIN"])]);
  const s = h.ok(await admin.post("/schools", h.schoolBody()));
  assert.equal((await admin.post(`/schools/${s.id}/delete`, { reason: "Not needed", waiver: true })).status, 409);
  h.ok(await admin.post(`/schools/${s.id}/cancel`, { reason: "School closed down" }));
  await h.prisma.school.update({ where: { id: s.id }, data: { status: "ARCHIVED", retentionUntil: new Date(0) } });
  const ask = h.ok(await owner.post(`/schools/${s.id}/delete`, { reason: "Retention is over", waiver: true }));
  assert.equal((await owner.post(`/approvals/${ask.approvalId}/decide`, { approve: true })).status, 403);
  h.ok(await owner2.post(`/approvals/${ask.approvalId}/decide`, { approve: true }));
  const gone = await h.prisma.school.findUnique({ where: { id: s.id }, include: { users: true } });
  assert.equal(gone.status, "DELETED");
  assert.equal(gone.users.length, 0);
  assert.equal((await admin.post("/schools", h.schoolBody({ subdomain: gone.subdomain }))).status, 409, "subdomains are never reused");
});
test("module exceptions follow the dependency rules", async () => {
  const [owner, admin, plans] = await Promise.all([h.user(["OWNER"]), h.user(["ADMIN"]), h.plans()]);
  const id = await h.verifiedSchool(admin);
  h.ok(await admin.post(`/subscriptions/${id}/trial`, { planId: plans.starter }));
  const change = (who, moduleKey, enabled, extra) => who.post(`/modules/schools/${id}/override`, { moduleKey, enabled, reason: "Pilot school request", ...extra });
  assert.equal((await change(owner, "student", false)).status, 409, "core modules stay on");
  assert.equal((await change(admin, "staff", false)).status, 409, "attendance needs staff");
  assert.equal(h.ok(await change(admin, "library", true)).approved, false, "a free paid module is the Owner's decision");
  assert.equal(h.ok(await change(owner, "transport", true, { endsAt: new Date(Date.now() + 86_400_000) })).approved, true);
  const on = () => admin.get(`/modules/schools/${id}`).then((r) => h.ok(r).modules.find((m) => m.key === "transport").available);
  assert.equal(await on(), true);
  await h.prisma.moduleOverride.updateMany({ where: { schoolId: id }, data: { endsAt: new Date(0) } });
  await require("../src/services/jobs").runJobs(["overrides"]);
  assert.equal(await on(), false);
});
});
