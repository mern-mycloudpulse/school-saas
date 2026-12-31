const nodemailer = require("nodemailer");
const prisma = require("../config/prisma");
const env = require("../config/env");
const { getSettings } = require("./settings");
const { TEMPLATES } = require("../data/defaults");

const transport = env.hasSmtp
  ? nodemailer.createTransport({
      host: env.SMTP_HOST, port: env.SMTP_PORT, secure: env.SMTP_PORT === 465, requireTLS: env.SMTP_PORT !== 465,
      auth: { user: env.SMTP_USER, pass: env.SMTP_APP_PASSWORD }, connectionTimeout: 10_000, socketTimeout: 20_000,
    })
  : null;

const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fill = (textValue, vars) => textValue.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k] ?? ""));

async function send({ to, subject, body }) {
  if (!transport) throw new Error("Gmail SMTP is not set up in .env.local");
  const { branding } = await getSettings();
  const color = /^#[0-9a-f]{6}$/i.test(branding.primaryColor) ? branding.primaryColor : "#2563eb";
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:24px;color:#1e293b">
<p style="font-size:18px;font-weight:bold;color:${color}">${escapeHtml(branding.platformName)}</p>
<div style="line-height:1.6;white-space:pre-line">${escapeHtml(body).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`)}</div>
<p style="font-size:12px;color:#64748b;margin-top:24px">${escapeHtml(branding.emailFooter || "")}</p></div>`;
  await transport.sendMail({ from: { name: branding.platformName, address: env.SMTP_USER }, to, subject: subject.replace(/[\r\n]+/g, " "), text: body, html });
}

async function render(key, vars) {
  const template = (await prisma.template.findUnique({ where: { key } })) ?? TEMPLATES.find((t) => t.key === key);
  const { branding } = await getSettings();
  const all = { platform: branding.platformName, ...vars };
  return { subject: fill(template.subject, all), body: fill(template.body, all) };
}

// These hold one-time codes or links, so the log never keeps their text.
const PRIVATE = new Set(["login_code", "platform_invite", "password_reset", "school_invite"]);

/** Sends one template by email now and records the result. Never throws. */
async function notify(key, to, vars, { schoolId = null } = {}) {
  const { subject, body } = await render(key, vars);
  const secret = PRIVATE.has(key);
  const row = { template: key, schoolId, channel: "EMAIL", recipient: to, subject: secret ? key.replace("_", " ") : subject, body: secret ? "(hidden)" : body, attempts: 1 };
  if (!transport) {
    if (!env.isProduction && secret) console.log(`\n[email not set up] To: ${to}\n${body}\n`);
    await prisma.delivery.create({ data: { ...row, status: "SKIPPED", error: "Gmail SMTP is not set up" } });
    return false;
  }
  try {
    await send({ to, subject, body });
    await prisma.delivery.create({ data: { ...row, status: "SENT", sentAt: new Date() } });
    return true;
  } catch (error) {
    // Codes and links are not retried: the person asks for a new one instead.
    await prisma.delivery.create({ data: { ...row, status: "FAILED", error: error.message.slice(0, 300), attempts: secret ? 99 : 1, nextTryAt: new Date(Date.now() + 5 * 60_000) } });
    return false;
  }
}

/** Emails every active School Admin of a school. */
async function notifySchool(schoolId, key, vars = {}) {
  const school = await prisma.school.findUnique({ where: { id: schoolId }, include: { users: { where: { status: { not: "DEACTIVATED" }, role: "SCHOOL_ADMIN" } } } });
  if (!school || school.isTest) return;
  const people = school.users.length ? school.users : [{ name: school.name, email: school.email }];
  for (const p of people) await notify(key, p.email, { school: school.name, code: school.code, name: p.name, ...vars }, { schoolId });
}

/** Emails active team members who hold a permission. */
async function notifyTeam(permission, title, message) {
  const roles = await prisma.role.findMany({ where: { permissions: { has: permission } }, select: { key: true } });
  const users = await prisma.platformUser.findMany({ where: { status: "ACTIVE", roles: { hasSome: roles.map((r) => r.key) } } });
  for (const u of users) await notify("platform_alert", u.email, { name: u.name, title, message });
}

// Emails go out after the response, so slow mail never blocks a screen.
const later = (promise) => { promise.catch((e) => console.error("Background email failed:", e.message)); };

module.exports = { send, render, notify, notifySchool, notifyTeam, later, transport };
