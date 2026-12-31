// Fills the separate "demo" copy with made-up schools, so every screen has something to show.
process.env.DB_SCHEMA = "demo";
const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const prisma = require("../src/config/prisma");
const seed = require("./seed");
const { ONBOARDING } = require("../src/data/defaults");
const { addDays, addMonths, financialYear } = require("../src/lib/util");
const { deadlines } = require("../src/services/support");

// Only for the sample data. These people do not exist and cannot sign in to the real data.
const DEMO_PASSWORD = "Sample-school-2026";
const now = new Date();
const ago = (days) => addDays(now, -days);
const id = () => crypto.randomUUID();
const MONTHS = { MONTHLY: 1, QUARTERLY: 3, ANNUAL: 12 };
const PRICE = { MONTHLY: "monthly", QUARTERLY: "quarterly", ANNUAL: "annual" };

const TEAM = [
  ["Asha Rao", "owner", ["OWNER"]], ["Vikram Sethi", "owner2", ["OWNER"]], ["Meera Nair", "admin", ["ADMIN"]], ["Rohan Gupta", "finance", ["FINANCE"]],
  ["Kavya Iyer", "support", ["SUPPORT"]], ["Imran Khan", "onboarding", ["ONBOARDING"]], ["Dev Patel", "technical", ["TECHNICAL"]], ["Neha Joshi", "auditor", ["AUDITOR"]],
];
// name, city, state, board, status, plan, cycle, days since start, students
const SCHOOLS = [
  ["Green Valley Public School", "Pune", "Maharashtra", "CBSE", "ACTIVE", "standard", "ANNUAL", 330, 940],
  ["St. Mary's Convent School", "Nagpur", "Maharashtra", "ICSE", "ACTIVE", "premium", "ANNUAL", 210, 2140],
  ["Sunrise International School", "Bengaluru", "Karnataka", "IB", "ACTIVE", "premium", "QUARTERLY", 170, 1310],
  ["Little Flowers Primary School", "Indore", "Madhya Pradesh", "State Board", "ACTIVE", "starter", "MONTHLY", 128, 262],
  ["Vidya Mandir High School", "Chennai", "Tamil Nadu", "State Board", "ACTIVE", "standard", "QUARTERLY", 95, 610],
  ["Delhi Scholars Academy", "Delhi", "Delhi", "CBSE", "GRACE", "standard", "MONTHLY", 94, 720],
  ["Riverdale School", "Kochi", "Kerala", "ICSE", "SUSPENDED", "starter", "MONTHLY", 160, 180],
  ["Heritage Global School", "Jaipur", "Rajasthan", "CBSE", "TRIAL", "standard", "ANNUAL", 10, 450],
  ["Blue Bells School", "Lucknow", "Uttar Pradesh", "CBSE", "TRIAL", "starter", "MONTHLY", 4, 120],
  ["Horizon Public School", "Surat", "Gujarat", "CBSE", "VERIFIED", null, null, 6, 0],
  ["New Era School", "Bhopal", "Madhya Pradesh", "State Board", "PENDING_VERIFICATION", null, null, 3, 0],
  ["Shanti Niketan Vidyalaya", "Hyderabad", "Telangana", "CBSE", "REGISTERED", null, null, 1, 0],
  ["Oakwood School", "Mumbai", "Maharashtra", "Cambridge", "CANCELLED", "starter", "MONTHLY", 200, 95],
];

async function main() {
  if (process.env.DB_SCHEMA !== "demo") throw new Error("Sample data can only go into the demo copy");
  await seed();
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 12);
  // Lets the sample School Admins sign in too.
  await prisma.schoolUser.updateMany({ where: { status: "ACTIVE", passwordHash: null }, data: { passwordHash } });
  if (await prisma.school.count()) return console.log("The demo copy already has sample data.");
  const team = TEAM.map(([name, key, roles], i) => ({ id: id(), name, email: `${key}@demo.example`, phone: `90000000${10 + i}`, roles, status: "ACTIVE", passwordHash, lastReviewedAt: i % 2 ? ago(40) : null, createdAt: ago(340 - i * 20) }));
  await prisma.platformUser.createMany({ data: team });
  const who = Object.fromEntries(TEAM.map(([, key], i) => [key, team[i]]));
  await prisma.plan.updateMany({ data: { status: "PUBLISHED" } });
  const plans = Object.fromEntries((await prisma.plan.findMany({ include: { versions: true } })).map((p) => [p.key, p.versions[0]]));
  await prisma.planVersion.updateMany({ data: { effectiveFrom: ago(400) } });
  const { value: tax } = await prisma.setting.findUnique({ where: { key: "tax" } });
  await prisma.setting.update({ where: { key: "tax" }, data: { value: { ...tax, legalName: "Sample Software Pvt Ltd", address: "12 MG Road\nPune, Maharashtra 411001", taxNumber: "27AAAAA0000A1Z5" } } });

  const D = Object.fromEntries("school branch schoolUser schoolUsage onboardingItem schoolStatusEvent schoolDocument schoolNote subscription subscriptionEvent invoice payment paymentAllocation ledgerEntry reservedIdentifier auditLog ticket ticketMessage".split(" ").map((k) => [k, []]));
  const invoices = [];
  const statusPath = { ACTIVE: ["VERIFIED", "ACTIVE"], GRACE: ["VERIFIED", "ACTIVE", "GRACE"], SUSPENDED: ["VERIFIED", "ACTIVE", "GRACE", "SUSPENDED"], CANCELLED: ["VERIFIED", "ACTIVE", "CANCELLED"], TRIAL: ["VERIFIED", "TRIAL"], VERIFIED: ["VERIFIED"], PENDING_VERIFICATION: [], REGISTERED: [] };

  SCHOOLS.forEach(([name, city, state, board, status, plan, cycle, days, students], i) => {
    const s = id();
    const code = `SCH${1001 + i}`;
    const slug = name.toLowerCase().replace(/[^a-z]+/g, "-").replace(/^-|-$/g, "");
    const registered = ago(days + 9);
    const v = plan && plans[plan];
    const paying = v && status !== "TRIAL";
    // Periods run from the start day. A late school's last period is the unpaid one.
    const starts = [];
    if (paying) for (let d = ago(days); d <= now; d = addMonths(d, MONTHS[cycle])) starts.push(d);
    const unpaid = ["GRACE", "SUSPENDED"].includes(status);
    if (status === "CANCELLED") starts.splice(3);
    const lastPaid = unpaid ? starts.at(-1) : starts.length && addMonths(starts.at(-1), MONTHS[cycle]);
    const steps = ["VERIFIED", ...statusPath[status].slice(1)];
    D.school.push({
      id: s, code, subdomain: slug, name, city, state, board, status, type: i % 3 ? "K-12" : "Secondary", address: `${10 + i} School Road`, pincode: "400001", phone: `98765432${10 + i}`, email: `office@${slug}.example`,
      approxStudents: students || 300, approxStaff: Math.ceil((students || 300) / 18), registrationNumber: `REG-${5000 + i}`, source: i % 4 ? "PLATFORM" : "SELF", consentBy: "Principal", consentAt: registered, createdAt: registered, taxNumber: null,
      verifiedAt: statusPath[status].length ? addDays(registered, 4) : null, statusReason: status === "SUSPENDED" ? "Non-payment" : null, graceEndsAt: status === "GRACE" ? addDays(now, 3) : null, cancelledAt: status === "CANCELLED" ? lastPaid : null, exportUntil: status === "CANCELLED" ? addDays(now, 12) : null, tags: i % 5 ? [] : ["Priority"],
    });
    D.reservedIdentifier.push({ value: code, kind: "CODE", schoolId: s }, { value: slug, kind: "SUBDOMAIN", schoolId: s });
    D.branch.push({ schoolId: s, name: "Main campus", city, isMain: true, createdAt: registered });
    if (i < 3) D.branch.push({ schoolId: s, name: "Junior wing", city, createdAt: addDays(registered, 20) });
    D.schoolUser.push({ schoolId: s, name: `Principal ${name.split(" ")[0]}`, email: `principal@${slug}.example`, phone: `91234567${10 + i}`, designation: "Principal", isOwner: true, status: v ? "ACTIVE" : "INVITED", passwordHash: v ? passwordHash : null, lastLoginAt: v && status !== "CANCELLED" ? ago(i % 6) : null, createdAt: registered });
    const active = v && !["CANCELLED"].includes(status);
    D.schoolUsage.push({ schoolId: s, students, parents: Math.round(students * 1.6), teachers: Math.round(students / 24), staff: Math.round(students / 60), activeUsers: Math.round(students * 0.7), storageMb: students * 4, smsUsed: students * 2, modulesUsed: active ? ["dashboard", "student", "attendance", "fees"] : [], attendanceDays: active ? 20 - i : 0, lastActiveAt: active ? ago(status === "SUSPENDED" ? 21 : i % 5) : null });
    ONBOARDING.forEach(([key, label], sort) => {
      const done = active ? sort < (status === "TRIAL" ? 4 : 7) : sort === 0 && status === "VERIFIED";
      D.onboardingItem.push({ schoolId: s, key, label, sort, doneAt: done ? addDays(registered, sort + 2) : null, doneBy: done ? "Imran Khan" : null });
    });
    D.schoolStatusEvent.push({ schoolId: s, to: "REGISTERED", reason: "Added by the platform team", by: "Imran Khan", createdAt: registered });
    const when = { VERIFIED: addDays(registered, 4), TRIAL: ago(days), ACTIVE: ago(days), GRACE: lastPaid ? addDays(lastPaid, 1) : now, SUSPENDED: lastPaid ? addDays(lastPaid, 8) : now, CANCELLED: lastPaid || now };
    if (statusPath[status].length) steps.forEach((to, n) => D.schoolStatusEvent.push({ schoolId: s, from: n ? steps[n - 1] : "REGISTERED", to, reason: { VERIFIED: "Documents approved", TRIAL: "Trial started", ACTIVE: "First invoice paid", GRACE: "Renewal not paid", SUSPENDED: "Non-payment", CANCELLED: "School closed its account" }[to], by: ["GRACE", "SUSPENDED"].includes(to) ? "System" : "Meera Nair", createdAt: when[to] }));
    if (status === "PENDING_VERIFICATION") D.schoolStatusEvent.push({ schoolId: s, from: "REGISTERED", to: status, reason: "Documents received", by: "Imran Khan", createdAt: ago(2) });
    if (status !== "REGISTERED") for (const type of ["Registration certificate", "Signatory ID"]) D.schoolDocument.push({ schoolId: s, type, fileName: `${type.toLowerCase().replace(" ", "-")}.pdf`, storedName: `demo-${id()}.pdf`, mime: "application/pdf", size: 120_000, status: status === "PENDING_VERIFICATION" ? "PENDING" : "APPROVED", reviewedBy: status === "PENDING_VERIFICATION" ? null : "Imran Khan", reviewedAt: status === "PENDING_VERIFICATION" ? null : addDays(registered, 4), createdAt: addDays(registered, 1) });
    if (i % 3 === 0) D.schoolNote.push({ schoolId: s, author: "Kavya Iyer", body: "Prefers phone calls after 3 PM.", createdAt: addDays(registered, 6) });
    D.auditLog.push({ at: registered, userId: who.onboarding.id, userName: "Imran Khan", roles: ["ONBOARDING"], action: "schools.create", entity: "school", entityId: s, schoolId: s, after: { code, name } });
    if (!v) return;

    const mrr = Math.round(v[PRICE[cycle]] / MONTHS[cycle]);
    const subStatus = { SUSPENDED: "EXPIRED" }[status] ?? status;
    D.subscription.push({ schoolId: s, planVersionId: v.id, cycle, status: subStatus, trialUsed: status === "TRIAL" || i % 2 === 0, trialEndsAt: status === "TRIAL" ? addDays(ago(days), 14) : null, startedAt: paying ? starts[0] : null, periodStart: paying ? (unpaid ? starts.at(-2) : starts.at(-1)) : null, periodEnd: paying ? lastPaid : null, createdAt: ago(days) });
    const event = (type, detail, mrrBefore, mrrAfter, effectiveAt, by = "Meera Nair") => D.subscriptionEvent.push({ schoolId: s, type, detail, mrrBefore, mrrAfter, by, effectiveAt });
    if (status === "TRIAL") return event("TRIAL_STARTED", `${v.students} students, 14 days`, 0, 0, ago(days));
    starts.forEach((at, n) => {
      const last = n === starts.length - 1;
      const paid = !(last && unpaid);
      const subtotal = v[PRICE[cycle]] + (n ? 0 : v.setupFee);
      const taxAmount = Math.round(subtotal * 0.18);
      const total = subtotal + taxAmount;
      invoices.push({ at, row: {
        id: id(), schoolId: s, type: n ? "RENEWAL" : "SUBSCRIPTION", status: paid ? "PAID" : "OVERDUE", lines: [{ description: `${plan[0].toUpperCase() + plan.slice(1)} plan, ${cycle.toLowerCase()}`, amount: v[PRICE[cycle]], recurring: true }, ...(n || !v.setupFee ? [] : [{ description: "One-time setup fee", amount: v.setupFee, recurring: false }])],
        subtotal, taxRate: 18, tax: taxAmount, total, paid: paid ? total : 0, recurring: v[PRICE[cycle]], periodStart: at, periodEnd: addMonths(at, MONTHS[cycle]), issuedAt: addDays(at, -7), dueAt: at, paidAt: paid ? at : null, appliedAt: paid ? at : null, createdBy: n ? "System" : "Meera Nair", createdAt: addDays(at, -7),
        ...(paid ? {} : { apply: { kind: "RENEW", planVersionId: v.id } }),
        parties: { seller: { name: "Sample Software Pvt Ltd", address: "12 MG Road\nPune, Maharashtra 411001", taxNumber: "27AAAAA0000A1Z5", taxLabel: "GST", bank: "" }, buyer: { name, address: `${10 + i} School Road, ${city}, ${state}`, taxNumber: null, placeOfSupply: state } },
      }, name, bank: i % 2 });
      if (paid) event(n ? "RENEWED" : i % 2 ? "STARTED" : "CONVERTED", n ? "Renewed for one more period" : `${plan}, ${cycle.toLowerCase()}`, n ? mrr : 0, mrr, at, n ? "System" : "Meera Nair");
    });
    if (status === "SUSPENDED") event("EXPIRED", "Not renewed", mrr, 0, when.SUSPENDED, "System");
    if (status === "CANCELLED") event("CANCELLED", "Account closed", mrr, 0, lastPaid);
  });

  // Numbers follow the issue date, as they would in real use.
  const last = {};
  for (const { row, bank } of invoices.sort((a, b) => a.row.issuedAt - b.row.issuedAt)) {
    const series = `INV/${financialYear(row.issuedAt)}`;
    last[series] = (last[series] ?? 0) + 1;
    row.number = `${series}/${String(last[series]).padStart(4, "0")}`;
    D.invoice.push(row);
    D.ledgerEntry.push({ schoolId: row.schoolId, at: row.issuedAt, type: "INVOICE", reference: row.number, description: `${row.type.toLowerCase()} invoice`, debit: row.total });
    if (row.status !== "PAID") continue;
    const p = { id: id(), schoolId: row.schoolId, invoiceId: row.id, amount: row.total, method: bank ? "BANK" : "RAZORPAY", reference: bank ? `UTR${700000 + D.payment.length}` : `pay_demo${1000 + D.payment.length}`, status: "VERIFIED", receivedAt: row.paidAt, recordedBy: bank ? "Rohan Gupta" : "Razorpay", verifiedBy: bank ? "Rohan Gupta" : "Razorpay", verifiedAt: row.paidAt, createdAt: row.paidAt };
    D.payment.push(p);
    D.paymentAllocation.push({ paymentId: p.id, invoiceId: row.id, amount: row.total });
    D.ledgerEntry.push({ schoolId: row.schoolId, at: row.paidAt, type: "PAYMENT", reference: p.reference, description: `${p.method.toLowerCase()} payment`, credit: row.total });
  }
  D.ledgerEntry.sort((a, b) => a.at - b.at);
  const late = D.invoice.find((x) => x.status === "OVERDUE");
  D.payment.push({ id: id(), schoolId: late.schoolId, invoiceId: late.id, amount: late.total, method: "CHEQUE", reference: "CHQ004512", status: "PENDING", receivedAt: ago(1), recordedBy: "Rohan Gupta", createdAt: ago(1) });

  const TICKETS = [
    [0, "Fee receipt shows the wrong date", "Technical issue", "P2", "IN_PROGRESS", 0.1], [1, "Cannot import student list from Excel", "Onboarding and data import", "P3", "WAITING", 2], [2, "Attendance page is not loading", "Technical issue", "P1", "ESCALATED", 0.4],
    [3, "How do I add a new class?", "How-to", "P4", "NEW", 0.05], [5, "We paid by cheque, please check", "Billing and subscription", "P2", "OPEN", 0.6], [4, "Report card needs the school logo", "Feature request", "P4", "RESOLVED", 6], [0, "Reset a teacher's login", "Account and access", "P3", "CLOSED", 14], [1, "Invoice copy for March", "Billing and subscription", "P3", "CLOSED", 21],
  ];
  const technical = [who.technical, who.support, who.finance];
  for (const [n, [i, subject, category, priority, status, days]] of TICKETS.entries()) {
    const createdAt = ago(days);
    const done = ["RESOLVED", "CLOSED"].includes(status);
    const t = { id: id(), number: `T-${1001 + n}`, schoolId: D.school[i].id, subject, description: `${subject}. Please help us, our staff is waiting.`, category, priority, status, source: "AGENT", level: status === "ESCALATED" ? 2 : 1, assigneeId: status === "NEW" ? null : technical[n % 3].id, createdAt, ...(await deadlines(priority, createdAt)), respondedAt: ["NEW", "OPEN"].includes(status) ? null : addDays(createdAt, 0.03), pausedAt: status === "WAITING" ? ago(1) : null, resolvedAt: done ? addDays(createdAt, 0.8) : null, closedAt: status === "CLOSED" ? addDays(createdAt, 3) : null, resolutionNote: done ? "Explained the steps on a call." : null, rating: status === "CLOSED" ? 4 + (n % 2) : null };
    D.ticket.push(t);
    if (t.respondedAt) D.ticketMessage.push({ ticketId: t.id, kind: "REPLY", author: technical[n % 3].name, body: "Thank you for telling us. We are looking into it.", createdAt: t.respondedAt });
    if (n === 0) D.ticketMessage.push({ ticketId: t.id, kind: "INTERNAL", author: "Dev Patel", body: "Looks like a time zone problem in the receipt.", createdAt: ago(0.02) });
  }

  for (const [table, data] of Object.entries(D)) if (data.length) await prisma[table].createMany({ data });
  const [transport, overdue] = [D.school[0], D.school[5]];
  await Promise.all([
    prisma.numberSeries.createMany({ data: [{ key: "SCHOOL", last: 1000 + SCHOOLS.length }, { key: "TICKET", last: 1000 + TICKETS.length }, ...Object.entries(last).map(([key, n]) => ({ key, last: n }))] }),
    prisma.moduleOverride.create({ data: { schoolId: transport.id, moduleKey: "transport", enabled: true, reason: "One month trial of the transport module", endsAt: addDays(now, 25), approvedBy: "Asha Rao" } }),
    prisma.coupon.create({ data: { code: "WELCOME10", kind: "PERCENT", value: 10, validFrom: ago(30), validUntil: addDays(now, 60), maxUses: 50, createdBy: "Meera Nair" } }),
    prisma.incident.create({ data: { title: "Slow attendance page", status: "MONITORING", impact: "Some schools saw a slow attendance page in the morning.", createdBy: "Dev Patel", updates: [{ at: ago(0.4), by: "Dev Patel", body: "Some schools see a slow attendance page." }, { at: ago(0.2), by: "Dev Patel", body: "A fix is live. We are watching it.", status: "MONITORING" }] } }),
    prisma.article.create({ data: { title: "How to add a class", category: "How-to", body: "Open Academic, then Classes, then Add class.", status: "PUBLISHED", updatedBy: "Kavya Iyer" } }),
    prisma.cannedResponse.createMany({ data: [{ title: "Ask for a screenshot", body: "Could you please send a screenshot of the page and the time it happened?" }, { title: "Payment received", body: "We have received your payment. Thank you." }] }),
    prisma.featureFlag.create({ data: { key: "new_report_cards", name: "New report cards", description: "A cleaner report card design", schoolIds: [transport.id] } }),
    prisma.announcement.create({ data: { title: "Holiday support hours", body: "Our support team works from 10 AM to 4 PM on 1 January.", type: "SERVICE", channels: ["EMAIL"], target: { statuses: ["ACTIVE"], plans: [], states: [], boards: [], schoolIds: [], ownersOnly: false }, createdBy: "Meera Nair" } }),
    prisma.legalDocument.create({ data: { type: "TERMS", version: 1, title: "Terms of service (sample)", body: "This is sample text. Replace it with your own terms.", effectiveAt: ago(300), publishedBy: "Asha Rao" } }),
    prisma.approval.create({ data: { type: "SCHOOL_SUSPEND", title: `Suspend ${overdue.name}`, payload: { category: "Non-payment" }, reason: "The renewal is overdue and the school does not answer.", permission: "schools.manage", schoolId: overdue.id, requestedById: who.finance.id, requestedBy: who.finance.name } }),
  ]);
  console.log("Sample data is ready. The sign-in emails and the password are in scripts/seed-demo.js.");
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
