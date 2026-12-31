const { Router } = require("express");
const prisma = require("../config/prisma");

const router = Router();

router.get("/", async (req, res) => {
  try {
    const [row] = await prisma.$queryRaw`SELECT now() AS time`;
    res.json({ status: "ok", database: "connected", databaseTime: row.time });
  } catch (error) {
    console.error("Database health check failed:", error.message);
    res.status(503).json({ status: "error", database: "unreachable" });
  }
});

module.exports = router;
