const prisma = require("../config/prisma");
const { fail, z, text } = require("../lib/util");
const { BOARDS, STATES, CLASSES, MONTHS, WHEN, LATE } = require("../data/rules");

const int = (min, max) => z.coerce.number().int().min(min).max(max);
const classNo = int(1, 12);
const longText = (max) => z.string().trim().max(max).nullish().transform((v) => v || "");
const sources = z.array(z.object({ covers: text(200), url: z.url({ protocol: /^https?$/, error: "Enter a full web address for the source" }).max(500), checked: z.boolean().default(false) })).min(1, "Add at least one source").max(20);
const realDay = (day, month) => day <= new Date(Date.UTC(2023, month, 0)).getUTCDate();
const unique = (list) => new Set(list).size === list.length;

const boardShape = z.object({
  lastDay: int(1, 31), lastMonth: int(1, 12), lastDateFrom: classNo, late: z.enum(Object.keys(LATE)),
  passFrom: classNo, recognisedOnly: z.boolean(),
  noDirect: z.array(classNo).max(12).transform((v) => [...new Set(v)].sort((a, b) => a - b)), approvalDays: int(1, 365),
  sectionLimit: int(1, 100), sectionMax: int(1, 100), sectionMaxFor: longText(300),
  documents: z.array(z.object({ name: text(150), when: z.enum(Object.keys(WHEN)), from: classNo, to: classNo }).refine((d) => d.from <= d.to, "A document's first class must come before its last class")).min(1, "Add at least one document").max(40),
  notes: longText(3000), sources,
}).refine((v) => realDay(v.lastDay, v.lastMonth), { message: "The last date does not exist", path: ["lastDay"] })
  .refine((v) => v.sectionMax >= v.sectionLimit, { message: "The special-case limit cannot be below the normal limit", path: ["sectionMax"] })
  .refine((v) => v.sectionMax === v.sectionLimit || v.sectionMaxFor, { message: "Say which students the special-case limit is for", path: ["sectionMaxFor"] })
  .refine((v) => unique(v.documents.map((d) => `${d.name.toLowerCase()}|${d.when}`)), { message: "The same document is listed twice", path: ["documents"] });

const age = z.coerce.number().min(1).max(25).multipleOf(0.5, "Write ages in years, such as 6 or 5.5");
const maxAge = z.preprocess((v) => (v === "" || v === undefined ? null : v), age.nullable());
const stateShape = z.object({
  cutDay: int(1, 31), cutMonth: int(1, 12),
  ages: z.array(z.object({ class: z.enum(CLASSES), min: age, max: maxAge }).refine((a) => a.max === null || a.max > a.min, "The oldest age must be above the youngest age")).min(1, "Add the age for at least one class").max(CLASSES.length)
    .refine((v) => unique(v.map((a) => a.class)), "The same class is listed twice")
    .transform((v) => [...v].sort((a, b) => CLASSES.indexOf(a.class) - CLASSES.indexOf(b.class))),
  notes: longText(3000), sources,
}).refine((v) => realDay(v.cutDay, v.cutMonth), { message: "The date does not exist", path: ["cutDay"] });

const isBoard = (scope) => BOARDS.includes(scope);
const checkScope = (scope) => (isBoard(scope) || STATES.includes(scope) ? scope : fail(404, "Rules not found"));
const parseRules = (scope, value) => (isBoard(scope) ? boardShape : stateShape).parse(value);

const day = (d, m) => `${d} ${MONTHS[m - 1]}`;
const sourceText = (r) => r.sources.map((s) => `${s.covers}: ${s.url} (${s.checked ? "checked" : "not checked yet"})`).join("\n");
/** The rules in plain words, as [label, text]. Screens, approvals and schools all show this. */
function describe(scope, r) {
  const other = [["Other rules", r.notes || "None"], ["Sources", sourceText(r)]];
  if (!isBoard(scope)) return [["Age is counted on", day(r.cutDay, r.cutMonth)], ...r.ages.map((a) => [a.class, `At least ${a.min} years${a.max === null ? "" : `, and not older than ${a.max} years`}`]), ...other];
  return [
    ["Last date to join", `${day(r.lastDay, r.lastMonth)}, for Class ${r.lastDateFrom} and above`],
    ["After the last date", LATE[r.late]],
    ["Must have passed the previous class", `Class ${r.passFrom} and above`],
    ["Previous school", r.recognisedOnly ? "Must be recognised by a board or the government" : "Any school"],
    ["No direct admission", r.noDirect.length ? `Class ${r.noDirect.join(", Class ")}. A student from another board can join only when the parents transfer or the family moves.` : "None"],
    ["Board's approval for those students", `Within ${r.approvalDays} days after admission`],
    ["Students in a section", r.sectionMax > r.sectionLimit ? `${r.sectionLimit}, or up to ${r.sectionMax} for: ${r.sectionMaxFor}` : `${r.sectionLimit}`],
    ["Documents", r.documents.map((d) => `${d.name}: ${WHEN[d.when]}, ${d.from === d.to ? `Class ${d.from}` : `Class ${d.from} to ${d.to}`}`).join("\n")],
    ...other,
  ];
}
/** What changed between two versions, one line for each rule. */
function changesBetween(scope, before, after) {
  const old = new Map(before ? describe(scope, before) : []);
  const now = new Map(describe(scope, after));
  const lines = [];
  for (const [label, value] of now) if (old.get(label) !== value) lines.push(old.has(label) ? `${label}\nBefore: ${old.get(label)}\nNow: ${value}` : `${label}\nNew: ${value}`);
  for (const [label, value] of old) if (!now.has(label)) lines.push(`${label}\nRemoved: ${value}`);
  return lines;
}

const newestFirst = [{ effectiveFrom: "desc" }, { version: "desc" }];
/** The version that applies on a date. Admissions keep its id, so a later change never rewrites the past. */
const rulesOn = (scope, at = new Date()) => prisma.ruleVersion.findFirst({ where: { scope, cancelledAt: null, effectiveFrom: { lte: at } }, orderBy: newestFirst });
/** The last version made, which may not have started yet. A new change always builds on it. */
const latest = (scope) => prisma.ruleVersion.findFirst({ where: { scope, cancelledAt: null }, orderBy: { version: "desc" } });

/** The rules one school must follow on a date: its board's, plus its state's age limits when they are known. */
async function rulesForSchool(school, at = new Date()) {
  if (!isBoard(school.board)) fail(409, "There are no admission rules for this school's board");
  const state = STATES.find((s) => s.toLowerCase() === school.state.trim().toLowerCase());
  const [board, ages] = await Promise.all([rulesOn(school.board, at), state ? rulesOn(state, at) : null]);
  const show = (v) => v && { id: v.id, version: v.version, effectiveFrom: v.effectiveFrom, rules: v.rules, summary: describe(v.scope, v.rules) };
  return { board: { name: school.board, ...show(board) }, state: { name: school.state, ...show(ages) } };
}

module.exports = { isBoard, checkScope, parseRules, describe, changesBetween, rulesOn, latest, rulesForSchool, newestFirst };
