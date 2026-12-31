// Starting values. Management can change all of these in System Settings.
const SETTINGS = {
  branding: { platformName: "School SaaS", tagline: "", primaryColor: "#2563eb", emailFooter: "", defaultDomain: "schoolsaas.local" },
  general: { timeZone: "Asia/Kolkata", currency: "INR", dateFormat: "DD MMM YYYY", languages: ["en", "hi"], financialYearStart: 4 },
  tax: { legalName: "", address: "", taxNumber: "", taxLabel: "GST", rates: [{ rate: 18, from: "2017-07-01" }] },
  billing: {
    invoicePrefix: "INV", creditPrefix: "CN", paymentTermDays: 7, graceDays: 7, renewalInvoiceDays: 15,
    renewalReminders: [30, 15, 7, 1], overdueReminders: [1, 3, 5, 7], autoSuspend: false,
    refundLimit: 1000000, discountLimit: 10, reconcileDays: 7, bankDetails: "",
  },
  subscriptions: { trialDays: 14, maxTrialExtensionDays: 7, conversionDays: 7, usageWarning: 90, overagePercent: 5 },
  security: { minPassword: 10, maxFailedLogins: 5, idleMinutes: 30, sessionHours: 12, codeMinutes: 10, reauthMinutes: 10, inviteHours: 72, ipAllowList: [] },
  support: { impersonationMinutes: 30, autoCloseDays: 7, reopenDays: 7, waitReminders: [3, 5], attachmentMb: 10,
    sla: { P1: { respondHours: 1, resolveHours: 8 }, P2: { respondHours: 4, resolveDays: 1 }, P3: { respondDays: 1, resolveDays: 3 }, P4: { respondDays: 2, resolveDays: 7 } } },
  notifications: { quietFrom: 21, quietTo: 9, maxRetries: 4, alertEscalationHours: 24 },
  retention: { exportDays: 30, retentionDays: 180, moduleExportDays: 30, auditActiveMonths: 24, backupNote: "" },
  maintenance: { enabled: false, mode: "READ_ONLY", message: "" },
  health: { loginWeight: 30, attendanceWeight: 20, paymentWeight: 30, ticketWeight: 20, healthyFrom: 70, watchFrom: 40 },
};

// Changing these needs a second person and a fresh password check.
const CRITICAL_SETTINGS = ["tax", "billing", "security", "retention"];

const SETTING_PERMISSION = {
  branding: "settings.general", general: "settings.general", subscriptions: "settings.general", support: "settings.general", notifications: "settings.general",
  tax: "settings.tax", billing: "settings.tax", security: "settings.security", retention: "settings.backup",
  maintenance: "settings.maintenance", health: "owner.approve",
};

const M = (key, name, group, needs, description) => ({ key, name, group, needs, description });
const MODULES = [
  M("dashboard", "Dashboard", "CORE", [], "School overview, KPIs and activity"),
  M("academic", "Academic Management", "CORE", [], "Academic years, classes, sections, subjects"),
  M("student", "Student Management", "CORE", [], "Student profiles, enrolment, documents"),
  M("roles", "Roles and Permissions", "CORE", [], "Access for teachers and staff"),
  M("settings", "School Settings", "CORE", [], "School profile, branding, configuration"),
  M("admission", "Admission", "STANDARD", ["academic", "student"], "Enquiries, applications, approvals"),
  M("staff", "Teacher and Staff", "STANDARD", [], "Staff profiles, assignments, records"),
  M("attendance", "Attendance", "STANDARD", ["student", "staff"], "Student and staff attendance"),
  M("timetable", "Timetable", "STANDARD", ["academic", "staff"], "Class and teacher schedules"),
  M("fees", "Fees and Finance", "STANDARD", ["student", "academic"], "Fee structure, collection, dues, expenses"),
  M("exams", "Examination and Results", "STANDARD", ["academic", "student"], "Exams, marks, report cards"),
  M("homework", "Homework", "STANDARD", ["academic", "student"], "Homework, submissions, evaluation"),
  M("parent", "Parent Management", "STANDARD", ["student"], "Parent profiles and student linking"),
  M("communication", "Communication", "STANDARD", [], "Notices, SMS, email, push"),
  M("events", "Events and Calendar", "STANDARD", [], "Holidays, events, academic calendar"),
  M("reports", "Reports", "STANDARD", [], "Academic, financial, attendance reports"),
  M("hr", "HR and Payroll", "OPTIONAL", ["staff"], "Leave, salary, payroll"),
  M("transport", "Transport", "OPTIONAL", ["student", "fees"], "Vehicles, routes, drivers"),
  M("library", "Library", "OPTIONAL", ["student", "staff"], "Books, issue and return, fines"),
  M("inventory", "Inventory and Assets", "OPTIONAL", [], "Stock, purchases, assets"),
  M("hostel", "Hostel", "OPTIONAL", ["student", "fees"], "Rooms, allocation, charges"),
  M("certificates", "Certificates and Documents", "OPTIONAL", ["student"], "ID cards, transfer and bonafide certificates"),
];
const core = MODULES.filter((m) => m.group === "CORE").map((m) => m.key);
const standard = MODULES.filter((m) => m.group === "STANDARD").map((m) => m.key);

const rs = (n) => n * 100;
// Prices and limits are examples. Plans start as drafts, so nothing is sold until the Owner publishes them.
// The free trial is a plan like the others, but it cannot be sold. Its key never changes.
const TRIAL_PLAN = "trial";
const PLANS = [
  { key: TRIAL_PLAN, name: "Free Trial", description: "What a school can use during its free trial", status: "PUBLISHED", sort: 0, monthly: 0, quarterly: 0, annual: 0, setupFee: 0, students: 300, staff: 30, branches: 1, storageGb: 5, smsCredits: 1000, modules: [...core, "admission", "staff", "attendance", "fees", "communication", "reports"] },
  { key: "starter", name: "Starter", description: "For small schools", sort: 1, monthly: rs(1999), quarterly: rs(5699), annual: rs(19990), setupFee: 0, students: 300, staff: 30, branches: 1, storageGb: 5, smsCredits: 1000, modules: [...core, "admission", "staff", "attendance", "fees", "communication", "reports"] },
  { key: "standard", name: "Standard", description: "For mid-size schools", sort: 2, monthly: rs(4999), quarterly: rs(14249), annual: rs(49990), setupFee: rs(5000), students: 1000, staff: 100, branches: 2, storageGb: 25, smsCredits: 5000, modules: [...core, ...standard] },
  { key: "premium", name: "Premium", description: "For large or multi-branch schools", sort: 3, supportLevel: "PRIORITY", whiteLabel: true, monthly: rs(9999), quarterly: rs(28499), annual: rs(99990), setupFee: rs(10000), students: 5000, staff: 500, branches: 10, storageGb: 100, smsCredits: 20000, modules: MODULES.map((m) => m.key) },
];

const ADDONS = [
  { key: "transport", name: "Transport module", monthly: rs(999), moduleKey: "transport" },
  { key: "library", name: "Library module", monthly: rs(499), moduleKey: "library" },
  { key: "hostel", name: "Hostel module", monthly: rs(799), moduleKey: "hostel" },
  { key: "hr", name: "HR and Payroll module", monthly: rs(999), moduleKey: "hr" },
  { key: "storage-10", name: "Extra storage (10 GB)", monthly: rs(299), limitKey: "storageGb", limitQty: 10 },
  { key: "sms-1000", name: "Extra SMS (1,000 a month)", monthly: rs(249), limitKey: "smsCredits", limitQty: 1000 },
  { key: "branch", name: "Extra branch", monthly: rs(999), limitKey: "branches", limitQty: 1 },
];

const ONBOARDING = [
  ["documents", "Documents checked and school verified"],
  ["plan", "Plan or trial assigned"],
  ["admin", "First School Admin activated"],
  ["profile", "School profile completed"],
  ["academic", "Academic year and classes set up"],
  ["staff", "Staff added"],
  ["import", "Student data imported"],
];

const T = (key, name, group, critical, subject, body) => ({ key, name, group, critical, subject, body, variables: [...new Set(`${subject} ${body}`.match(/\{\{\w+\}\}/g) ?? [])].map((v) => v.slice(2, -2)) });
const TEMPLATES = [
  T("login_code", "Login code", "SYSTEM", true, "{{code}} is your {{platform}} login code", "Hello {{name}},\n\nYour login code is {{code}}. It works for {{minutes}} minutes.\n\nIf you did not try to sign in, change your password and tell your administrator."),
  T("platform_invite", "Team invite", "SYSTEM", true, "You are invited to {{platform}}", "Hello {{name}},\n\nYou have been invited to the {{platform}} team. Set your password here:\n\n{{link}}\n\nThis link works for {{hours}} hours."),
  T("password_reset", "Password reset", "SYSTEM", true, "Reset your {{platform}} password", "Hello {{name}},\n\nSet a new password here:\n\n{{link}}\n\nThis link works for {{hours}} hours. If you did not ask for this, ignore this email."),
  T("security_alert", "Security alert", "SYSTEM", true, "{{platform}}: {{title}}", "Hello {{name}},\n\n{{message}}"),
  T("platform_alert", "Alert for the platform team", "SYSTEM", false, "{{platform}}: {{title}}", "{{message}}"),
  T("school_registered", "Registration received", "SCHOOL", false, "We received your registration for {{school}}", "Hello {{name}},\n\nThank you for registering {{school}}. Your school code is {{code}}. We will check your documents and write to you."),
  T("school_verified", "School verified", "SCHOOL", false, "{{school}} is verified", "Hello {{name}},\n\n{{school}} is verified. We will now set up your plan."),
  T("school_corrections", "Corrections needed", "SCHOOL", false, "We need corrections for {{school}}", "Hello {{name}},\n\nWe could not verify {{school}} yet.\n\nReason: {{reason}}"),
  T("school_invite", "School Admin invite", "SCHOOL", true, "Set up your admin account for {{school}}", "Hello {{name}},\n\nYou are the School Admin of {{school}} (school code {{code}}). Set your password here:\n\n{{link}}\n\nThis link works for {{hours}} hours."),
  T("school_status", "School status changed", "SCHOOL", true, "{{school}}: {{title}}", "Hello {{name}},\n\n{{message}}"),
  T("support_access", "Support access notice", "SCHOOL", true, "Our support team viewed {{school}}", "Hello {{name}},\n\n{{agent}} viewed {{school}} in read-only mode.\n\nReason: {{reason}}"),
  T("trial_ending", "Trial ending", "BILLING", true, "Your trial for {{school}} ends on {{date}}", "Hello {{name}},\n\nThe free trial for {{school}} ends on {{date}}. Choose a plan to continue. Your data is kept."),
  T("renewal_reminder", "Renewal reminder", "BILLING", true, "{{school}}: renewal due on {{date}}", "Hello {{name}},\n\nThe subscription for {{school}} renews on {{date}}.\n\n{{details}}"),
  T("invoice_issued", "Invoice issued", "BILLING", true, "Invoice {{number}} for {{school}}", "Hello {{name}},\n\nInvoice {{number}} for {{amount}} is due on {{date}}.\n\n{{pay}}"),
  T("invoice_overdue", "Invoice overdue", "BILLING", true, "Invoice {{number}} is overdue", "Hello {{name}},\n\nInvoice {{number}} for {{amount}} was due on {{date}}. Please pay to avoid suspension.\n\n{{pay}}"),
  T("payment_received", "Payment received", "BILLING", true, "Payment received: {{amount}}", "Hello {{name}},\n\nWe received {{amount}} for {{school}}. Reference: {{reference}}. Thank you."),
  T("credit_note", "Credit note issued", "BILLING", true, "Credit note {{number}}", "Hello {{name}},\n\nCredit note {{number}} for {{amount}} was issued against invoice {{invoice}}.\n\nReason: {{reason}}"),
  T("usage_warning", "Usage limit warning", "BILLING", true, "{{school}} has used {{percent}}% of its {{limit}} limit", "Hello {{name}},\n\n{{school}} has used {{percent}}% of its {{limit}} limit. Upgrade or buy an add-on to keep adding records. Daily work is not affected."),
  T("module_change", "Module changed", "SCHOOL", false, "{{school}}: {{title}}", "Hello {{name}},\n\n{{message}}"),
  T("ticket_update", "Ticket update", "SUPPORT", false, "[{{number}}] {{title}}", "Hello {{name}},\n\n{{message}}\n\nTicket: {{number}} {{subject}}"),
  T("announcement", "Announcement", "SCHOOL", false, "{{title}}", "{{message}}"),
];

const INTEGRATIONS = [
  { key: "email", name: "Email (Gmail SMTP)", purpose: "Login codes, invites, invoices and notices" },
  { key: "razorpay", name: "Payment gateway (Razorpay)", purpose: "Collect subscription payments" },
  { key: "sms", name: "SMS provider", purpose: "OTPs and alerts" },
  { key: "whatsapp", name: "WhatsApp Business", purpose: "Notices and reminders" },
  { key: "push", name: "Push notifications", purpose: "Mobile app alerts" },
  { key: "storage", name: "File storage", purpose: "Documents, photos and PDFs" },
  { key: "monitoring", name: "Monitoring and error tracking", purpose: "Uptime and errors" },
];

module.exports = { SETTINGS, CRITICAL_SETTINGS, SETTING_PERMISSION, MODULES, PLANS, TRIAL_PLAN, ADDONS, ONBOARDING, TEMPLATES, INTEGRATIONS };
