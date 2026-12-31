const env = require("./config/env");
const app = require("./app");
const prisma = require("./config/prisma");
const { startJobs } = require("./services/jobs");

const server = app.listen(env.PORT, (error) => {
  if (error) {
    console.error("API could not start:", error.message);
    process.exit(1);
  }
  console.log(`API running at http://localhost:${env.PORT}`);
  startJobs();
});

function shutdown() {
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
