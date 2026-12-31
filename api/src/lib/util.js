const crypto = require("node:crypto");
const { z } = require("zod");

class AppError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const fail = (status, message, code) => { throw new AppError(status, message, code); };

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");
const randomToken = () => crypto.randomBytes(32).toString("base64url");

const DAY = 86_400_000;
const addDays = (date, days) => new Date(new Date(date).getTime() + days * DAY);
const daysBetween = (from, to) => Math.ceil((new Date(to) - new Date(from)) / DAY);

function addMonths(date, months) {
  const d = new Date(date);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
  return d;
}

// The platform works in India time (UTC+5:30, no daylight saving).
const IST = 5.5 * 3_600_000;
const localParts = (date = new Date()) => {
  const d = new Date(new Date(date).getTime() + IST);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), weekday: d.getUTCDay() };
};
const startOfDay = (date = new Date()) => {
  const p = localParts(date);
  return new Date(Date.UTC(p.year, p.month - 1, p.day) - IST);
};
const startOfMonth = (date = new Date()) => {
  const p = localParts(date);
  return new Date(Date.UTC(p.year, p.month - 1, 1) - IST);
};
const financialYear = (date = new Date(), startMonth = 4) => {
  const p = localParts(date);
  const start = p.month >= startMonth ? p.year : p.year - 1;
  return startMonth === 1 ? `${p.year}` : `${start}-${String(start + 1).slice(2)}`;
};

const rupees = (paise) => `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const showDate = (date) => new Date(date).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });

const uuid = z.uuid();
const reason = z.string().trim().min(5, "Please give a reason (at least 5 characters)").max(1000);
const text = (max = 200) => z.string().trim().min(1, "Required").max(max);
const optionalText = (max = 200) => z.string().trim().max(max).nullish().transform((v) => v || null);
const email = z.string().trim().toLowerCase().pipe(z.email("Enter a valid email"));
const phone = z.string().trim().transform((v) => v.replace(/[\s-]/g, "")).pipe(z.string().regex(/^\+?\d{10,14}$/, "Enter a valid phone number"));
const paise = z.coerce.number().int().min(0);

// Lists: ?page=1&size=20&sort=-createdAt&q=text. ?format=csv downloads every matching row.
function paging(query) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const size = Math.min(100, Math.max(1, Number.parseInt(query.size, 10) || 20));
  return { page, size, skip: (page - 1) * size, take: size };
}
function sorting(query, allowed, fallback) {
  const raw = String(query.sort || "");
  const key = raw.replace(/^-/, "");
  if (!allowed.includes(key)) return fallback;
  return { [key]: raw.startsWith("-") ? "desc" : "asc" };
}
const contains = (value) => ({ contains: String(value).slice(0, 100), mode: "insensitive" });

function csvCell(value) {
  let v = value === null || value === undefined ? "" : value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(v) && Number.isNaN(Number(v))) v = `'${v}`; // stops spreadsheet formulas from running
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}
const toCsv = (rows) => {
  if (!rows.length) return "No rows\n";
  const keys = Object.keys(rows[0]);
  return `\ufeff${[keys, ...rows.map((r) => keys.map((k) => r[k]))].map((r) => r.map(csvCell).join(",")).join("\r\n")}\r\n`;
};

module.exports = {
  AppError, fail, sha256, randomToken, DAY, addDays, addMonths, daysBetween, localParts, startOfDay, startOfMonth, financialYear,
  rupees, showDate, z, uuid, reason, text, optionalText, email, phone, paise, paging, sorting, contains, toCsv,
};
