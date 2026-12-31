const { describe, test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const h = require("./helper");
before(h.start); after(h.stop);

// These flows use their own schools and people, so they can run side by side.
describe("platform", { concurrency: 4 }, () => {
test("tickets pause their clock while waiting for the school", async () => {
  const [admin, support] = await Promise.all([h.user(["ADMIN"]), h.user(["SUPPORT"])]);
  const s = h.ok(await admin.post("/schools", h.schoolBody()));
  const t = h.ok(await support.post("/tickets", { schoolId: s.id, subject: "Menu is missing", description: "No timetable", category: "How-to", priority: "P1" }));
  const read = () => h.prisma.ticket.findUnique({ where: { id: t.id } });
  const start = await read();
  h.ok(await support.post(`/tickets/${t.id}/messages`, { kind: "REPLY", body: "Which class?", wait: true }));
  assert.equal((await read()).status, "WAITING");
  await h.prisma.ticket.update({ where: { id: t.id }, data: { pausedAt: new Date(Date.now() - 3_600_000) } });
  h.ok(await support.post(`/tickets/${t.id}/messages`, { kind: "SCHOOL", body: "Class 5" }));
  const later = await read();
  assert.ok(later.resolveBy - start.resolveBy >= 3_600_000);
  assert.equal((await support.post(`/tickets/${t.id}/status`, { status: "RESOLVED" })).status, 400, "a note is needed");
  h.ok(await support.post(`/tickets/${t.id}/status`, { status: "RESOLVED", note: "Turned on the module" }));
});
test("a message to all schools needs a second person", async () => {
  const [owner, owner2, admin, plans] = await Promise.all([h.user(["OWNER"]), h.user(["OWNER"]), h.user(["ADMIN"]), h.plans()]);
  const id = await h.verifiedSchool(admin);
  h.ok(await admin.post(`/subscriptions/${id}/trial`, { planId: plans.starter }));
  const base = { title: `Hello ${h.unique()}`, body: "New feature", type: "SERVICE", channels: ["EMAIL"] };
  const a = h.ok(await owner.post("/announcements", { ...base, target: {} }));
  const sent = h.ok(await owner.post(`/announcements/${a.id}/send`, {}));
  assert.equal(sent.approved, false);
  assert.equal((await owner.post(`/approvals/${sent.approvalId}/decide`, { approve: true })).status, 403);
  h.ok(await owner2.post(`/approvals/${sent.approvalId}/decide`, { approve: true }));
  const done = h.ok(await owner.get(`/announcements/${a.id}`));
  assert.equal(done.status, "SENT");
  assert.equal(done.recipients, done.stats.reduce((n, x) => n + x.count, 0));
  const one = h.ok(await admin.post("/announcements", { ...base, title: `One ${h.unique()}`, target: { schoolIds: [id] } }));
  assert.equal(h.ok(await admin.post(`/announcements/${one.id}/send`, {})).schools, 1);
});
test("critical settings need a second person, and every change has a version", async () => {
  const [owner, owner2, admin] = await Promise.all([h.user(["OWNER"]), h.user(["OWNER"]), h.user(["ADMIN"])]);
  const { billing, branding } = h.ok(await owner.get("/settings"));
  assert.equal((await admin.put("/settings/billing", { value: billing.value, reason: "Trying a change" })).status, 403);
  const ask = h.ok(await owner.put("/settings/billing", { value: { ...billing.value, graceDays: 7 }, reason: "Set the grace days" }));
  assert.equal(ask.approved, false);
  h.ok(await owner2.post(`/approvals/${ask.approvalId}/decide`, { approve: true }));
  h.ok(await admin.put("/settings/branding", { value: { ...branding.value, tagline: "Hi" }, reason: "New tagline" }));
  assert.ok(h.ok(await owner.get("/settings/branding/history")).length >= 2);
  h.ok(await admin.post("/settings/branding/rollback", { version: 1, reason: "Undo the tagline" }));
  const i = h.ok(await owner.get("/integrations"));
  assert.ok(!JSON.stringify(i).includes("SECRET"));
});
test("sensitive actions ask for the password again", async () => {
  const owner = await h.user(["OWNER"]);
  await h.prisma.session.updateMany({ where: { userId: owner.id }, data: { reauthAt: new Date(0) } });
  const { branding } = h.ok(await owner.get("/settings"));
  const r = await owner.put("/settings/branding", { value: branding.value, reason: "Checking the lock" });
  assert.equal(r.data.code, "REAUTH");
  h.ok(await owner.post("/auth/reauth", { password: h.PASSWORD }));
  h.ok(await owner.put("/settings/branding", { value: branding.value, reason: "Checking the lock" }));
});
test("exports are logged and other websites are refused", async () => {
  const owner = await h.user(["OWNER"]);
  assert.match(h.ok(await owner.get("/schools?format=csv")), /Code,Name|No rows/);
  assert.equal(h.ok(await owner.get("/exports")).rows[0].name, "schools");
  assert.equal((await owner.post("/auth/logout", {}, { origin: "https://evil.example" })).status, 403);
  h.ok(await owner.get("/audit?q=export"));
});
});
