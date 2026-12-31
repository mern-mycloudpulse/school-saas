const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const h = require("./helper");
const seed = require("../scripts/seed");
const { rulesForSchool } = require("../src/services/rules");
const { addDays } = require("../src/lib/util");

let owner, admin, support, auditor;
before(async () => {
  await h.start();
  await h.prisma.ruleVersion.deleteMany({});
  await h.prisma.approval.updateMany({ where: { type: { in: ["RULES", "RULES_CANCEL"] }, status: "PENDING" }, data: { status: "CANCELLED" } });
  await seed();
  [owner, admin, support, auditor] = await Promise.all([["OWNER"], ["ADMIN"], ["SUPPORT"], ["AUDITOR"]].map((r) => h.user(r)));
});
after(h.stop);

const read = async (scope) => h.ok(await owner.get(`/rules/${scope}`));
const send = (who, scope, page, rules, effectiveFrom = new Date(), base = page.latest) => who.put(`/rules/${scope}`, { rules, baseVersion: base, effectiveFrom, reason: "New circular from CBSE" });
const school = { board: "CBSE", state: "Delhi" };

test("only the right roles can see and change the rules", async () => {
  const page = await read("CBSE");
  assert.equal(page.current.version, 1);
  assert.equal((await support.get("/rules/CBSE")).status, 403);
  h.ok(await auditor.get("/rules/CBSE"));
  assert.equal((await send(auditor, "CBSE", page, { ...page.current.rules, sectionLimit: 39 })).status, 403);
  assert.equal((await owner.get("/rules/Atlantis")).status, 404);
});

test("an admin's change waits for the Owner, and schools see it only after approval", async () => {
  const page = await read("CBSE");
  const rules = { ...page.current.rules, sectionLimit: 38 };
  const ask = h.ok(await send(admin, "CBSE", page, rules));
  assert.equal(ask.approved, false);
  assert.equal((await rulesForSchool(school)).board.rules.sectionLimit, 40);
  assert.ok((await read("CBSE")).pending);
  assert.equal((await send(owner, "CBSE", page, rules)).status, 409, "one change at a time");
  assert.equal((await admin.post(`/approvals/${ask.approvalId}/decide`, { approve: true })).status, 403);
  const a = await h.prisma.approval.findUnique({ where: { id: ask.approvalId } });
  assert.match(a.payload.whatChanges, /^Students in a section\nBefore: 40.*\nNow: 38/);
  h.ok(await owner.post(`/approvals/${ask.approvalId}/decide`, { approve: true }));
  const now = await rulesForSchool(school);
  assert.equal(now.board.rules.sectionLimit, 38);
  assert.equal(now.board.version, 2);
  assert.equal((await h.prisma.ruleVersion.findUnique({ where: { scope_version: { scope: "CBSE", version: 1 } } })).rules.sectionLimit, 40, "the old version is kept");
});

test("the Owner's own change applies at once, later dates wait, and a waiting version can be cancelled", async () => {
  const page = await read("CBSE");
  const soon = addDays(new Date(), 20);
  assert.equal(h.ok(await send(owner, "CBSE", page, { ...page.current.rules, sectionLimit: 35 }, soon)).approved, true);
  assert.equal((await rulesForSchool(school)).board.rules.sectionLimit, page.current.rules.sectionLimit);
  assert.equal((await rulesForSchool(school, addDays(new Date(), 21))).board.rules.sectionLimit, 35);
  const next = await read("CBSE");
  assert.equal(next.versions[0].state, "SCHEDULED");
  assert.equal((await send(owner, "CBSE", next, { ...page.current.rules, sectionLimit: 30 })).status, 400, "cannot start before the newest version");
  assert.equal((await send(owner, "CBSE", next, { ...page.current.rules, sectionLimit: 30 }, soon, page.latest)).status, 409, "an old copy cannot overwrite a newer one");
  assert.equal((await owner.post("/rules/CBSE/cancel", { version: page.latest, reason: "Trying an old one" })).status, 409);
  h.ok(await owner.post("/rules/CBSE/cancel", { version: next.latest, reason: "CBSE took it back" }));
  assert.equal((await rulesForSchool(school, addDays(new Date(), 21))).board.rules.sectionLimit, page.current.rules.sectionLimit);
  const back = await read("CBSE");
  assert.equal(back.versions[0].state, "CANCELLED");
  h.ok(await send(owner, "CBSE", back, { ...page.current.rules, sectionLimit: 37 }));
  assert.equal((await read("CBSE")).current.version, next.latest + 1, "a cancelled number is not used again");
});

test("an approval given after the start date starts today", async () => {
  const page = await read("Goa");
  const rules = { cutDay: 1, cutMonth: 6, ages: [{ class: "Class 1", min: 6, max: "" }], sources: [{ covers: "Class 1", url: "https://example.org/a", checked: true }] };
  const ask = h.ok(await send(admin, "Goa", page, rules));
  const a = await h.prisma.approval.findUnique({ where: { id: ask.approvalId } });
  await h.prisma.approval.update({ where: { id: a.id }, data: { payload: { ...a.payload, effectiveFrom: addDays(new Date(), -5) } } });
  h.ok(await owner.post(`/approvals/${a.id}/decide`, { approve: true }));
  assert.equal(await h.prisma.ruleVersion.count({ where: { scope: "Goa", effectiveFrom: { lt: addDays(new Date(), -1) } } }), 0);
  assert.equal((await rulesForSchool({ board: "CBSE", state: " goa " })).state.rules.ages[0].max, null);
});

test("wrong values are refused", async () => {
  const page = await read("CBSE");
  const { rules } = page.current;
  const bad = [{ lastDay: 31, lastMonth: 2 }, { sectionLimit: 50, sectionMax: 45 }, { sources: [{ covers: "x", url: "javascript:alert(1)", checked: true }] }, { documents: [{ name: "TC", when: "ALWAYS", from: 9, to: 2 }] }, { documents: [] }];
  for (const x of bad) assert.equal((await send(owner, "CBSE", page, { ...rules, ...x })).status, 400, JSON.stringify(x));
  assert.equal((await send(owner, "CBSE", page, rules)).status, 400, "nothing changed");
  assert.equal((await send(owner, "CBSE", page, { ...rules, sectionLimit: 36 }, addDays(new Date(), -3))).status, 400, "not in the past");
  const delhi = await read("Delhi");
  const ages = (list) => send(owner, "Delhi", delhi, { ...delhi.current.rules, ages: list });
  assert.equal((await ages([{ class: "Class 1", min: 7, max: 6 }])).status, 400);
  assert.equal((await ages([{ class: "Class 1", min: 6 }, { class: "Class 1", min: 5 }])).status, 400);
});

test("a signed-in school reads its own rules, and other boards cannot be added", async () => {
  const id = h.unique();
  const s = await h.prisma.school.create({ data: { code: `R${id}`, subdomain: `r-${id}`, name: `School ${id}`, type: "K-12", board: "CBSE", address: "1 Main Road", city: "Delhi", state: "Delhi", phone: "9812345678", email: `${id}@school.test`, status: "ACTIVE" } });
  const u = await h.prisma.schoolUser.create({ data: { schoolId: s.id, name: "Asha", email: `${id}@admin.test`, phone: `p${id}`, status: "ACTIVE", isOwner: true } });
  await h.prisma.schoolSession.create({ data: { userId: u.id, tokenHash: require("../src/lib/util").sha256(id), expiresAt: addDays(new Date(), 1) } });
  assert.equal((await h.call("GET", "/school/admission-rules")).status, 401);
  const out = h.ok(await h.call("GET", "/school/admission-rules", null, `school_session=${id}`));
  assert.equal(out.state.rules.ages[0].min, 6);
  assert.ok(out.board.summary.length > 5);
  assert.equal((await h.call("PUT", "/school/admission-rules", {}, `school_session=${id}`)).status, 404);
  assert.equal((await admin.post("/schools", h.schoolBody({ board: "ICSE" }))).status, 400);
  assert.equal(h.ok(await owner.get("/rules")).find((x) => x.state === "Kerala").current, null);
});
