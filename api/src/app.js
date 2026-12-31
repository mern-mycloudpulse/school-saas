const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const morgan = require("morgan");
const { ZodError } = require("zod");
const env = require("./config/env");
const { authenticate } = require("./lib/auth");
const { authenticateSchool, schoolGate } = require("./lib/schoolAuth");
const { getSettings } = require("./lib/settings");
const { AppError, fail } = require("./lib/util");
const { rulesForSchool } = require("./services/rules");
const healthRoutes = require("./routes/health.routes");

const app = express();

// Set TRUST_PROXY=1 when the API runs behind one proxy, so the real visitor address is used.
if (process.env.TRUST_PROXY) app.set("trust proxy", Number(process.env.TRUST_PROXY));
app.use(helmet());
// Each website may only talk to its own part of the API.
const siteOf = (req) => (/^\/api\/school\//i.test(req.path) ? env.SCHOOL_WEB_URL : env.WEB_URL);
// While developing, the same website may also be opened by this computer's network address, e.g. from a phone.
const LAN = /^(10\.\d+|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+$/;
function allowedOrigin(req) {
  const site = siteOf(req);
  const { origin } = req.headers;
  if (env.isProduction || !origin || !URL.canParse(origin)) return site;
  const [a, b] = [new URL(origin), new URL(site)];
  return LAN.test(a.hostname) && a.port === b.port && a.protocol === b.protocol ? origin : site;
}
app.use(cors((req, done) => done(null, { origin: allowedOrigin(req), credentials: true })));
// Links in emails carry a one-time token, so it is kept out of the log.
morgan.token("safe-url", (req) => req.originalUrl.replace(/(\/invite\/)[^/?]+/, "$1***"));
app.use(morgan(":method :safe-url :status :response-time ms"));

app.use("/api/health", healthRoutes);
app.use("/api/webhooks", require("./modules/billing").hook);

app.use(express.json({ limit: "1mb" }));
app.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  // Browsers cannot send these from another site without permission, which blocks forged requests.
  if (!["GET", "HEAD"].includes(req.method) && req.headers.origin && req.headers.origin !== allowedOrigin(req)) fail(403, "This website is not allowed");
  next();
});

app.use("/api/auth", require("./modules/auth").routes);
app.use("/api/public", require("./modules/schools").open);

// The School Admin app. Anything added after the gate needs a signed-in School Admin.
app.use("/api/school/auth", require("./modules/schoolAuth").routes);
app.use("/api/school", authenticateSchool, schoolGate);
app.get("/api/school/admission-rules", async (req, res) => res.json(await rulesForSchool(req.school)));
app.use("/api/school", (req, res) => res.status(404).json({ status: "error", message: "Route not found" }));

app.use("/api", authenticate, async (req, res, next) => {
  const { maintenance } = await getSettings();
  const off = maintenance.enabled && !req.actor.can("settings.maintenance") && (maintenance.mode === "DOWNTIME" || req.method !== "GET");
  if (off) fail(503, maintenance.message || "The platform is under maintenance. Please try again later.");
  next();
});
for (const name of ["users", "schools", "subscriptions", "billing", "erpModules", "support", "notifications", "settings", "rules", "reports"]) app.use("/api", require(`./modules/${name}`).routes);

app.use((req, res) => {
  res.status(404).json({ status: "error", message: "Route not found" });
});

// eslint-disable-next-line no-unused-vars
app.use((error, req, res, next) => {
  if (res.headersSent) return res.end();
  if (error instanceof ZodError) {
    const issue = error.issues[0];
    return res.status(400).json({ status: "error", message: issue.message, field: issue.path.join(".") });
  }
  if (error instanceof AppError) return res.status(error.status).json({ status: "error", message: error.message, code: error.code });
  if (error.code === "P2002") return res.status(409).json({ status: "error", message: "This already exists" });
  if (error.code === "P2025") return res.status(404).json({ status: "error", message: "Not found" });
  if (error.type === "entity.too.large") return res.status(413).json({ status: "error", message: "The file or message is too large" });
  if (error.type === "entity.parse.failed") return res.status(400).json({ status: "error", message: "Invalid request" });
  console.error(error);
  return res.status(500).json({ status: "error", message: "Something went wrong. Please try again." });
});

module.exports = app;
