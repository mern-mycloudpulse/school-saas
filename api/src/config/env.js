const path = require("node:path");
const dotenv = require("dotenv");
const { z } = require("zod");

dotenv.config({ path: path.resolve(__dirname, "../../.env.local"), quiet: true });

const optional = z.string().trim().default("");

const schema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  // Address of the Super Admin website, used in email links and for CORS.
  WEB_URL: z.string().default("http://localhost:5174"),
  // Address of the School Admin website.
  SCHOOL_WEB_URL: z.string().default("http://localhost:5173"),
  // Empty means the real data. "demo" is a separate copy for trying things out.
  DB_SCHEMA: optional,
  DATABASE_URL: z
    .string({ error: "is missing" })
    .min(1, "is missing")
    .refine((url) => !url.includes("[YOUR-PASSWORD]"), "still contains [YOUR-PASSWORD]"),
  SMTP_HOST: z.string().default("smtp.gmail.com"),
  SMTP_PORT: z.coerce.number().default(465),
  SMTP_USER: optional,
  SMTP_APP_PASSWORD: optional,
  RAZORPAY_KEY_ID: optional,
  RAZORPAY_KEY_SECRET: optional,
  RAZORPAY_WEBHOOK_SECRET: optional,
});

const result = schema.safeParse(process.env);

if (!result.success) {
  const problems = result.error.issues.map((i) => `  ${i.path.join(".")} ${i.message}`);
  console.error(`Check apps/api/.env.local:\n${problems.join("\n")}`);
  process.exit(1);
}

const env = result.data;
// The demo copy holds made-up people, so it never sends email and never touches live payments.
if (env.DB_SCHEMA) {
  Object.assign(env, { SMTP_USER: "", SMTP_APP_PASSWORD: "" });
  if (!env.RAZORPAY_KEY_ID.startsWith("rzp_test_")) Object.assign(env, { RAZORPAY_KEY_ID: "", RAZORPAY_KEY_SECRET: "" });
}
env.isProduction = env.NODE_ENV === "production";
env.hasSmtp = Boolean(env.SMTP_USER && env.SMTP_APP_PASSWORD);
env.hasRazorpay = Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET);

module.exports = env;
