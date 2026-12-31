import { useEffect, useState } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Bell, Blocks, ChartColumn, CircleCheckBig, CreditCard, Database, GraduationCap, House, LifeBuoy, LogOut, Menu as MenuIcon, Repeat, School, ScrollText, Settings, UserRound, Users, X } from 'lucide-react'
import { http, queryClient } from '../lib/api.js'
import { useMe } from '../lib/me.js'

const REPORTS = ['reports.growth', 'reports.revenue', 'reports.usage', 'reports.support']
const SETTINGS = ['settings.view', 'settings.general', 'settings.tax', 'settings.security', 'settings.integrations', 'settings.legal', 'settings.backup', 'settings.maintenance']
const MENU = [
  ['Dashboard', '/', House, ['dashboard.view']],
  ['Schools', '/schools', School, ['schools.view']],
  ['Subscriptions', '/subscriptions', Repeat, ['subscriptions.view']],
  ['Billing', '/billing', CreditCard, ['billing.status']],
  ['Modules', '/modules', Blocks, ['modules.view']],
  ['Masters', '/masters', Database, ['rules.view']],
  ['Support', '/support', LifeBuoy, ['support.view']],
  ['Reports', '/reports', ChartColumn, REPORTS],
  ['Notifications', '/notifications', Bell, ['notifications.view']],
  ['Users and access', '/users', Users, ['users.view']],
  ['Settings', '/settings', Settings, SETTINGS],
  ['Audit log', '/audit', ScrollText, ['audit.view']],
]

const luminance = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255); return 0.3 * r + 0.59 * g + 0.11 * b }

export default function Layout({ children }) {
  const me = useMe()
  const at = useLocation()
  const navigate = useNavigate()
  const [open, setOpen] = useState(null)
  const shown = open === at.key
  const { data: waiting } = useQuery({ queryKey: ['/approvals', { size: 100 }], refetchInterval: 120_000 })
  const todo = waiting?.rows.filter((a) => a.canDecide).length ?? 0
  const { platformName, primaryColor } = me.branding
  useEffect(() => {
    document.title = `${platformName} Super Admin`
    document.documentElement.style.setProperty('--brand', primaryColor)
    document.documentElement.style.setProperty('--brand-ink', luminance(primaryColor) > 0.65 ? '#0f172a' : '#fff')
  }, [platformName, primaryColor])
  useEffect(() => { window.scrollTo(0, 0) }, [at.pathname])
  const signOut = async () => {
    await http.post('/auth/logout').catch(() => {})
    queryClient.clear()
    navigate('/login', { replace: true })
  }
  const item = ({ isActive }) => `flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium ${isActive ? 'bg-brand-soft text-brand' : 'text-slate-600 hover:bg-slate-100'}`
  return (
    <div className="lg:pl-60">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:bg-white focus:p-2">Skip to content</a>
      {shown && <div className="fixed inset-0 z-30 bg-slate-900/40 lg:hidden" onClick={() => setOpen(null)} />}
      <aside className={`no-print fixed inset-y-0 left-0 z-40 flex w-60 flex-col border-r border-slate-200 bg-white ${shown ? '' : 'max-lg:hidden'}`}>
        <Link to="/" className="flex h-14 items-center gap-2.5 border-b border-slate-100 px-4 font-semibold text-slate-900"><span className="rounded-lg bg-brand p-1.5 text-brand-ink"><GraduationCap size={18} aria-hidden /></span><span className="truncate">{platformName}</span></Link>
        <nav className="flex-1 space-y-0.5 overflow-y-auto p-3" aria-label="Main">
          {MENU.filter(([, , , needs]) => me.can(...needs)).map(([label, to, Icon]) => <NavLink key={to} to={to} end={to === '/'} className={item}><Icon size={18} aria-hidden />{label}</NavLink>)}
        </nav>
      </aside>
      <header className="no-print sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-slate-200 bg-white px-4 lg:px-6">
        <button type="button" className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden" aria-label={shown ? 'Close menu' : 'Open menu'} aria-expanded={shown} onClick={() => setOpen(shown ? null : at.key)}>{shown ? <X size={20} /> : <MenuIcon size={20} />}</button>
        <span className="flex-1" />
        <NavLink to="/approvals" className={item}><CircleCheckBig size={18} aria-hidden /><span className="max-sm:sr-only">Approvals</span>{todo > 0 && <span className="rounded-full bg-red-600 px-1.5 text-xs text-white">{todo}<span className="sr-only"> waiting</span></span>}</NavLink>
        <NavLink to="/profile" className={item}><UserRound size={18} aria-hidden /><span className="max-w-32 truncate max-sm:sr-only">{me.user.name}</span></NavLink>
        <button type="button" aria-label="Sign out" title="Sign out" className="rounded-lg p-2 text-slate-600 hover:bg-slate-100" onClick={signOut}><LogOut size={18} /></button>
      </header>
      {me.demo && <p className="no-print bg-amber-100 px-4 py-1.5 text-center text-xs font-medium text-amber-900">Sample data. Nothing here is real and no email is sent.</p>}
      {me.maintenance.enabled && <p className="no-print bg-red-100 px-4 py-1.5 text-center text-xs font-medium text-red-900">Maintenance mode is on. {me.maintenance.message}</p>}
      <main id="main" className="mx-auto max-w-7xl p-4 lg:p-6">{children}</main>
    </div>
  )
}
