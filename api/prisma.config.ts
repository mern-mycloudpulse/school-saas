import dotenv from "dotenv";
import { defineConfig } from "prisma/config";

dotenv.config({ path: ".env.local", quiet: true });

// DB_SCHEMA=demo points the tools at the separate demo data. Empty means the real data.
function withSchema(url: string) {
  const schema = process.env.DB_SCHEMA;
  if (!url || !schema) return url;
  return `${url}${url.includes("?") ? "&" : "?"}schema=${schema}`;
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  // Migrations need the session-mode pooler (port 5432).
  datasource: { url: withSchema(process.env.DIRECT_URL ?? "") },
});
