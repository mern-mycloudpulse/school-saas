import { lazy, Suspense } from 'react'
import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom'
import { useMe } from './lib/me.js'
import { Loading, Page, Problem } from './ui/kit.jsx'
import Layout from './ui/Layout.jsx'
import { Forgot, Login, SetPassword } from './pages/Auth.jsx'

const page = (load, name) => lazy(() => load().then((m) => ({ default: name ? m[name] : m.default })))
const schools = () => import('./pages/Schools.jsx')
const subs = () => import('./pages/Subscriptions.jsx')
const billing = () => import('./pages/Billing.jsx')
const users = () => import('./pages/Users.jsx')
const modules = () => import('./pages/Modules.jsx')
const support = () => import('./pages/Support.jsx')
const reports = () => import('./pages/Reports.jsx')
const notices = () => import('./pages/Notifications.jsx')
const rules = () => import('./pages/Rules.jsx')
const settings = () => import('./pages/Settings.jsx')

const Register = page(() => import('./pages/Register.jsx'))
const Dashboard = page(() => import('./pages/Dashboard.jsx'))
const SchoolDetail = page(() => import('./pages/SchoolDetail.jsx'))
const Profile = page(users, 'Profile')

/** [path, component, permissions]. Any one permission opens the page. */
const PAGES = [
  ['/schools', page(schools, 'SchoolList'), ['schools.view']],
  ['/schools/new', page(schools, 'NewSchool'), ['schools.create']],
  ['/schools/:id', SchoolDetail, ['schools.view']],
  ['/schools/:id/:tab', SchoolDetail, ['schools.view']],
  ['/support-view/:id', page(schools, 'SupportView'), ['impersonation.start']],
  ['/subscriptions', page(subs, 'SubscriptionList'), ['subscriptions.view']],
  ['/subscriptions/plans', page(subs, 'Plans'), ['subscriptions.view']],
  ['/subscriptions/add-ons', page(subs, 'AddOns'), ['subscriptions.view']],
  ['/subscriptions/coupons', page(subs, 'Coupons'), ['subscriptions.view']],
  ['/billing', page(billing, 'Invoices'), ['billing.status']],
  ['/billing/invoices/:id', page(billing, 'InvoiceDetail'), ['billing.view']],
  ['/billing/payments', page(billing, 'Payments'), ['billing.status']],
  ['/billing/credit-notes', page(billing, 'CreditNotes'), ['billing.view']],
  ['/billing/reconciliation', page(billing, 'Reconciliation'), ['billing.view']],
  ['/users', page(users, 'Team'), ['users.view']],
  ['/users/roles', page(users, 'Roles'), ['users.view']],
  ['/users/sessions', page(users, 'Sessions'), ['security.view']],
  ['/users/logins', page(users, 'Logins'), ['security.view', 'audit.view']],
  ['/users/:id', page(users, 'Member'), ['users.view']],
  ['/modules', page(modules, 'Catalog'), ['modules.view']],
  ['/modules/exceptions', page(modules, 'Exceptions'), ['modules.view']],
  ['/modules/bulk', page(modules, 'Bulk'), ['modules.catalog']],
  ['/modules/features', page(modules, 'Features'), ['modules.view']],
  ['/masters', page(() => import('./pages/Masters.jsx')), ['rules.view']],
  ['/masters/board-rules', page(rules, 'BoardRules'), ['rules.view']],
  ['/masters/board-rules/states', page(rules, 'StateRules'), ['rules.view']],
  ['/masters/board-rules/states/:state', page(rules, 'StateRule'), ['rules.view']],
  ['/masters/board-rules/states/:state/edit', page(rules, 'EditRules'), ['rules.edit']],
  ['/masters/board-rules/:board', page(rules, 'BoardRules'), ['rules.view']],
  ['/masters/board-rules/:board/edit', page(rules, 'EditRules'), ['rules.edit']],
  ['/support', page(support, 'Tickets'), ['support.view']],
  ['/support/incidents', page(support, 'Incidents'), ['support.view']],
  ['/support/articles', page(support, 'Articles'), ['support.view']],
  ['/support/replies', page(support, 'SavedReplies'), ['support.view']],
  ['/support/:id', page(support, 'TicketDetail'), ['support.view']],
  ['/reports', page(reports, 'ReportHome'), ['reports.growth', 'reports.revenue', 'reports.usage', 'reports.support']],
  ['/reports/schedules', page(reports, 'Schedules'), ['reports.export']],
  ['/reports/definitions', page(reports, 'Definitions'), ['reports.growth', 'reports.revenue', 'reports.usage', 'reports.support']],
  ['/reports/:key', page(reports, 'Report'), ['reports.growth', 'reports.revenue', 'reports.usage', 'reports.support']],
  ['/notifications', page(notices, 'Announcements'), ['notifications.view']],
  ['/notifications/deliveries', page(notices, 'Deliveries'), ['notifications.view']],
  ['/notifications/templates', page(notices, 'Templates'), ['notifications.view']],
  ['/notifications/:id', page(notices, 'AnnouncementDetail'), ['notifications.view']],
  ['/settings', page(settings, 'SettingsHome')],
  ['/settings/integrations', page(settings, 'Integrations'), ['settings.integrations', 'settings.tax', 'settings.view']],
  ['/settings/legal', page(settings, 'Legal'), ['settings.legal', 'settings.view']],
  ['/settings/backups', page(settings, 'Backups'), ['settings.backup', 'settings.view']],
  ['/settings/:key', page(settings, 'SettingSection')],
  ['/audit', page(settings, 'AuditLog'), ['audit.view']],
  ['/audit/exports', page(settings, 'ExportLog'), ['audit.view', 'reports.export']],
  ['/approvals', page(users, 'Approvals')],
  ['/profile', Profile],
]

function Private() {
  const { isPending, signedIn, error } = useMe()
  const at = useLocation()
  if (isPending) return <Loading />
  if (error && !signedIn && error.status !== 401) return <Problem error={error} retry={() => window.location.reload()} />
  return signedIn ? <Layout><Suspense fallback={<Loading />}><Outlet /></Suspense></Layout> : <Navigate to="/login" replace state={{ from: at.pathname + at.search }} />
}
function Guard({ needs, children }) {
  const { can } = useMe()
  return !needs || can(...needs) ? children : <Page title="No access"><p>Your role does not include this page. Ask a Platform Owner if you need it.</p></Page>
}
const Home = () => (useMe().can('dashboard.view') ? <Dashboard /> : <Profile />)

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/forgot" element={<Forgot />} />
      <Route path="/set-password/:token" element={<SetPassword />} />
      <Route path="/register" element={<Suspense fallback={<Loading />}><Register /></Suspense>} />
      <Route element={<Private />}>
        <Route index element={<Home />} />
        {PAGES.map(([path, View, needs]) => <Route key={path} path={path} element={<Guard needs={needs}><View /></Guard>} />)}
        <Route path="*" element={<Page title="Page not found"><p>This page does not exist. Use the menu to continue.</p></Page>} />
      </Route>
    </Routes>
  )
}
