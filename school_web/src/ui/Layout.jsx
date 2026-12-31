import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { ChevronDown, GraduationCap, LogOut, Menu as MenuIcon, UserRound, X } from 'lucide-react'
import { post, queryClient } from '../lib/api.js'
import { useBranding, useMe } from '../lib/me.js'
import { MENU } from '../lib/menu.js'

function Account({ user }) {
  const [open, setOpen] = useState(false)
  const box = useRef(null)
  const navigate = useNavigate()
  useEffect(() => {
    if (!open) return
    const outside = (e) => { if (!box.current?.contains(e.target)) setOpen(false) }
    const escape = (e) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape) }
  }, [open])
  const [problem, setProblem] = useState(null)
  const signOut = async () => {
    try {
      await post('/auth/logout')
    } catch (e) {
      // A 401 means the session had already ended.
      if (e.status !== 401) return setProblem('Could not sign out. Please try again.')
    }
    queryClient.clear()
    navigate('/login', { replace: true })
  }
  const item = 'flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-50'
  return (
    <div ref={box} className="relative">
      <button type="button" aria-expanded={open} aria-label={`Account: ${user.name}`} className="flex items-center gap-2 rounded-lg p-1.5 hover:bg-slate-100" onClick={() => setOpen(!open)}>
        <span className="flex size-8 items-center justify-center rounded-full bg-brand text-sm font-semibold text-brand-ink" aria-hidden>{user.name[0].toUpperCase()}</span>
        <span className="max-w-40 text-left max-sm:hidden"><span className="block truncate text-sm font-medium text-slate-900">{user.name}</span><span className="block truncate text-xs text-slate-500">{user.designation || 'School Admin'}</span></span>
        <ChevronDown size={16} className="text-slate-500" aria-hidden />
      </button>
      {open && (
        <div className="absolute right-0 z-40 mt-1 w-56 rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
          <p className="truncate border-b border-slate-100 px-3 py-2 text-xs text-slate-500">{user.email}</p>
          <Link to="/profile" className={item} onClick={() => setOpen(false)}><UserRound size={16} aria-hidden />My profile</Link>
          <button type="button" className={item} onClick={signOut}><LogOut size={16} aria-hidden />Sign out</button>
          {problem && <p role="alert" className="px-3 py-2 text-xs text-red-700">{problem}</p>}
        </div>
      )}
    </div>
  )
}

const Banner = ({ tone, children }) => <p className={`px-4 py-1.5 text-center text-xs font-medium ${tone}`}>{children}</p>
const day = (v) => new Date(v).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'long' })

export default function Layout() {
  const { user, school, modules, readOnly, maintenance, demo } = useMe()
  const platform = useBranding()
  const at = useLocation()
  // Remembers the page the menu was opened on, so moving to another page closes it.
  const [openedAt, setOpenedAt] = useState(null)
  const open = openedAt === at.key
  useEffect(() => { document.title = `${school.name} | ${platform}` }, [school.name, platform])
  useEffect(() => { window.scrollTo(0, 0) }, [at.pathname])
  return (
    <div className="lg:pl-64">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:bg-white focus:p-2">Skip to content</a>
      {open && <div className="fixed inset-0 z-30 bg-slate-900/40 lg:hidden" onClick={() => setOpenedAt(null)} />}
      <aside className={`fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-slate-200 bg-white ${open ? '' : 'max-lg:hidden'}`}>
        <div className="flex h-16 shrink-0 items-center gap-2.5 border-b border-slate-100 px-4">
          <span className="rounded-lg bg-brand p-1.5 text-brand-ink"><GraduationCap size={18} aria-hidden /></span>
          <span className="min-w-0 flex-1 truncate font-semibold text-slate-900">{platform}</span>
          <button type="button" aria-label="Close menu" className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden" onClick={() => setOpenedAt(null)}><X size={20} /></button>
        </div>
        <nav className="flex-1 space-y-0.5 overflow-y-auto p-3" aria-label="Main">
          {MENU.filter((m) => m.always || modules.includes(m.key)).map(({ key, path, label, icon: Icon }) => (
            <NavLink key={key} to={path} end={path === '/'} className={({ isActive }) => `flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium ${isActive ? 'bg-brand-soft text-brand' : 'text-slate-600 hover:bg-slate-100'}`}><Icon size={18} className="shrink-0" aria-hidden />{label}</NavLink>
          ))}
        </nav>
      </aside>
      <header className="sticky top-0 z-20 flex h-16 items-center gap-2 border-b border-slate-200 bg-white px-4 lg:px-6">
        <button type="button" className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden" aria-label="Open menu" aria-expanded={open} onClick={() => setOpenedAt(at.key)}><MenuIcon size={20} /></button>
        <div className="min-w-0 flex-1"><p className="truncate font-semibold text-slate-900">{school.name}</p><p className="truncate text-xs text-slate-500">{school.code}, {school.city}</p></div>
        <Account user={user} />
      </header>
      {demo && <Banner tone="bg-amber-100 text-amber-900">Sample data. Nothing here is real and no email is sent.</Banner>}
      {maintenance.enabled && <Banner tone="bg-red-100 text-red-900">Maintenance mode is on. {maintenance.message}</Banner>}
      {school.status === 'GRACE' && <Banner tone="bg-amber-100 text-amber-900">Your school's payment is overdue. Please pay{school.graceEndsAt ? ` by ${day(school.graceEndsAt)}` : ''} to keep full access.</Banner>}
      {readOnly && <Banner tone="bg-red-100 text-red-900">Your school can only view data right now. Please contact support to restore full access.</Banner>}
      <main id="main" className="mx-auto max-w-7xl p-4 lg:p-6"><Outlet /></main>
    </div>
  )
}
