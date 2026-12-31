// Adds starting values only where they are missing, so it is safe to run again.
const prisma = require("../src/config/prisma");
const { ROLES } = require("../src/data/permissions");
const D = require("../src/data/defaults");
const { FIRST_RULES } = require("../src/data/rules");

async function seed() {
  for (const r of ROLES) {
    // System roles always follow the agreed matrix.
    const data = { name: r.name, description: r.description, permissions: r.permissions, isSystem: true };
    await prisma.role.upsert({ where: { key: r.key }, create: { key: r.key, ...data }, update: data });
  }
  const skip = { skipDuplicates: true };
  await prisma.setting.createMany({ data: Object.entries(D.SETTINGS).map(([key, value]) => ({ key, value })), ...skip });
  await prisma.settingVersion.createMany({
    data: Object.entries(D.SETTINGS).map(([key, value]) => ({ key, value, version: 1, reason: "Starting value", by: "System" })), ...skip,
  });
  await prisma.ruleVersion.createMany({ data: FIRST_RULES, ...skip });
  await prisma.erpModule.createMany({ data: D.MODULES.map((m, i) => ({ ...m, sort: i })), ...skip });
  await prisma.addOn.createMany({ data: D.ADDONS, ...skip });
  await prisma.template.createMany({ data: D.TEMPLATES, ...skip });
  await prisma.integration.createMany({ data: D.INTEGRATIONS, ...skip });
  for (const p of D.PLANS) {
    if (await prisma.plan.findUnique({ where: { key: p.key } })) continue;
    const { key, name, description, sort, status, supportLevel, whiteLabel, ...version } = p;
    await prisma.plan.create({ data: { key, name, description, sort, status, supportLevel, whiteLabel, versions: { create: { version: 1, createdBy: "System", ...version } } } });
  }
}

module.exports = seed;

if (require.main === module) {
  seed()
    .then(() => console.log("Starting data is ready."))
    .catch((e) => { console.error(e.message); process.exitCode = 1; })
    .finally(() => prisma.$disconnect());
}
