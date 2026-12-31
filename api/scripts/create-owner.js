// Creates a Platform Owner and gives a one-time link to set the password.
const readline = require("node:readline/promises");
const prisma = require("../src/config/prisma");
const env = require("../src/config/env");
const seed = require("./seed");
const { email, phone, sha256, randomToken } = require("../src/lib/util");
const { audit } = require("../src/lib/audit");

async function main() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (question, check) => {
    for (;;) {
      const result = check.safeParse(await rl.question(question));
      if (result.success) return result.data;
      console.log(result.error.issues[0].message);
    }
  };
  await seed();
  const owners = await prisma.platformUser.count({ where: { roles: { has: "OWNER" }, status: "ACTIVE" } });
  if (owners) {
    console.log("An active Owner already exists. Invite other Owners from Users and access.");
    rl.close();
    return;
  }
  const name = (await rl.question("Your name: ")).trim() || "Owner";
  const data = { name, email: await ask("Your email (login codes go here): ", email), phone: await ask("Your phone: ", phone) };
  rl.close();
  const token = randomToken();
  const invite = { status: "INVITED", inviteTokenHash: sha256(token), inviteExpiresAt: new Date(Date.now() + 24 * 3_600_000) };
  const user = await prisma.platformUser.upsert({ where: { email: data.email }, create: { ...data, roles: ["OWNER"], ...invite }, update: { ...data, roles: ["OWNER"], ...invite } });
  await audit({ name: "Setup script", roles: [] }, { action: "users.create_owner", entity: "user", entityId: user.id });
  console.log(`\nOpen this link within 24 hours to set your password:\n${env.WEB_URL}/set-password/${token}\n`);
}
main().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => prisma.$disconnect());
