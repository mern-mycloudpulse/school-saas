// Every permission in the panel, grouped the way the matrix screen shows them.
const PERMISSIONS = {
  Dashboard: { "dashboard.view": "See the dashboard" },
  Schools: {
    "schools.view": "See schools",
    "schools.create": "Add schools",
    "schools.edit": "Edit school details and admins",
    "schools.verify": "Check documents and verify",
    "schools.onboard": "Work on the onboarding checklist",
    "schools.note": "Add internal notes",
    "schools.request_suspend": "Request a suspension",
    "schools.manage": "Approve suspensions, reactivate and cancel",
    "schools.delete": "Request deletion of a school",
    "schools.assign": "Assign schools to team members",
    "impersonation.start": "Request a support view of a school",
  },
  Subscriptions: {
    "subscriptions.view": "See plans and subscriptions",
    "subscriptions.assign": "Assign plans and trials",
    "subscriptions.manage": "Upgrade, downgrade, extend and cancel",
    "plans.edit": "Create, price and retire plans",
    "coupons.manage": "Create coupons",
    "discounts.give": "Give discounts",
  },
  Billing: {
    "billing.status": "See invoice and payment status",
    "billing.view": "See billing amounts",
    "billing.manage": "Create invoices, verify payments, reconcile",
    "billing.refund": "Request refunds, credit notes and write-offs",
    "billing.approve": "Approve refunds within the limit",
    "billing.override": "Accept a payment before it is checked",
  },
  Users: {
    "users.view": "See team members and roles",
    "users.manage": "Invite and deactivate team members",
    "roles.manage": "Create roles and change permissions",
    "security.view": "See sessions and login events",
    "security.manage": "End other people's sessions",
  },
  Modules: {
    "modules.view": "See module access",
    "modules.request": "Request a module exception",
    "modules.override": "Approve module exceptions",
    "modules.catalog": "Edit the catalog and bulk changes",
    "modules.flags": "Beta features and maintenance switches",
  },
  Support: {
    "support.view": "See tickets",
    "support.handle": "Reply to and work on tickets",
    "support.lead": "Assign, merge, escalate and run incidents",
  },
  Masters: {
    "rules.view": "See board rules and state age limits",
    "rules.edit": "Change board rules and state age limits",
  },
  Reports: {
    "reports.growth": "Growth and trial reports",
    "reports.revenue": "Revenue reports and figures",
    "reports.usage": "Usage and module reports",
    "reports.support": "Support reports",
    "reports.export": "Download and schedule reports",
  },
  Notifications: {
    "notifications.view": "See announcements and delivery logs",
    "notifications.send": "Send announcements",
    "notifications.incident": "Send maintenance and incident notices",
    "notifications.templates": "Edit all templates",
    "notifications.billing": "Edit billing templates",
  },
  Settings: {
    "settings.view": "See settings history",
    "settings.general": "Branding and general settings",
    "settings.tax": "Tax, invoice and billing settings",
    "settings.security": "Security settings",
    "settings.integrations": "Integrations",
    "settings.legal": "Legal documents",
    "settings.backup": "Backups and retention",
    "settings.maintenance": "Maintenance mode",
    "audit.view": "See the audit log",
  },
  Approvals: { "owner.approve": "Approve actions reserved for the Owner" },
};

const ALL = Object.values(PERMISSIONS).flatMap((group) => Object.keys(group));
const VIEW_ALL = [
  "dashboard.view", "billing.status", "billing.view", "users.view", "modules.view",
  "support.view", "reports.growth", "reports.revenue", "reports.usage", "reports.support",
  "notifications.view", "settings.view", "audit.view", "rules.view",
];

// The seven roles from section 2.1, with access from the agreed permission matrix.
const ROLES = [
  { key: "OWNER", name: "Platform Owner", description: "Full access, including settings, deletions and approvals", permissions: ALL },
  {
    key: "ADMIN", name: "Platform Admin", description: "Runs schools, plans, modules and users. No security or deletion approval",
    permissions: [
      "dashboard.view",
      ...Object.keys(PERMISSIONS.Schools),
      "subscriptions.view", "subscriptions.assign", "subscriptions.manage", "coupons.manage", "discounts.give",
      "billing.status", "billing.view", "billing.override",
      "users.view", "users.manage",
      "modules.view", "modules.request", "modules.override",
      ...Object.keys(PERMISSIONS.Support),
      "reports.growth", "reports.usage", "reports.support", "reports.export",
      "notifications.view", "notifications.send", "notifications.incident", "notifications.templates",
      "settings.general",
      ...Object.keys(PERMISSIONS.Masters),
    ],
  },
  {
    key: "FINANCE", name: "Finance Manager", description: "Invoices, payments, refunds within limit and revenue reports",
    permissions: [
      "dashboard.view", "schools.view", "schools.request_suspend", "subscriptions.view", "discounts.give",
      ...Object.keys(PERMISSIONS.Billing).filter((p) => p !== "billing.override"),
      "support.view", "support.handle", "reports.revenue", "reports.growth", "reports.export",
      "notifications.view", "notifications.billing", "settings.tax",
    ],
  },
  {
    key: "SUPPORT", name: "Support Agent", description: "Works on tickets for assigned schools",
    permissions: ["dashboard.view", "schools.view", "schools.note", "impersonation.start", "billing.status", "modules.view", "support.view", "support.handle"],
  },
  {
    key: "ONBOARDING", name: "Onboarding / Sales Manager", description: "Registers and onboards schools, runs trials",
    permissions: [
      "dashboard.view", "schools.view", "schools.create", "schools.edit", "schools.verify", "schools.onboard", "schools.note",
      "subscriptions.view", "subscriptions.assign", "discounts.give", "modules.view", "modules.request", "reports.growth", "reports.export",
    ],
  },
  {
    key: "TECHNICAL", name: "Technical Admin", description: "Integrations, backups and system health. No financial data",
    permissions: [
      "dashboard.view", "users.view", "security.view", "security.manage", "modules.view", "modules.flags", "support.view", "support.handle",
      "reports.usage", "reports.export", "notifications.view", "notifications.incident",
      "settings.integrations", "settings.backup", "settings.maintenance", "settings.security",
    ],
  },
  { key: "AUDITOR", name: "Auditor", description: "Read-only access to logs and reports", permissions: VIEW_ALL },
];

// Inviting someone with one of these needs the Owner's approval.
const SENSITIVE = ["owner.approve", "roles.manage", "billing.manage", "billing.refund", "settings.security", "settings.integrations", "schools.manage", "users.manage"];

module.exports = { PERMISSIONS, ALL, ROLES, SENSITIVE };
