const { PrismaClient } = require("@prisma/client");
const { PrismaPg } = require("@prisma/adapter-pg");
const env = require("./env");

const adapter = new PrismaPg(
 {
  connectionString: env.DATABASE_URL,
  connectionTimeoutMillis: 10_000,
  // Opening a connection is slow, so free ones are kept for five minutes.
  idleTimeoutMillis: 300_000,
  keepAlive: true,
  allowExitOnIdle: true,
  // Encrypts the connection. Supabase signs with its own CA, so checking the
  // certificate needs that CA file: add it as `ca` before going to production.
  ssl: { rejectUnauthorized: false },
  },
  env.DB_SCHEMA ? { schema: env.DB_SCHEMA } : undefined,
);

module.exports = new PrismaClient({
  adapter,
  transactionOptions: { maxWait: 10_000, timeout: 30_000 },
});
