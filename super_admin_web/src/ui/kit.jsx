import { useEffect, useRef, useState } from 'react'
import { Link, NavLink } from 'react-router-dom'
import { ChevronRight, Copy, Inbox, LoaderCircle, MoreHorizontal, TriangleAlert } from 'lucide-react'
import { words } from '../lib/format.js'
import { toast } from '../lib/overlay.js'

const LOOKS = {
  primary: 'bg-brand text-brand-ink hover:opacity-90',
  plain: 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50',
  danger: 'bg-red-600 text-white hover:bg-red-700',
  quiet: 'text-slate-600 hover:bg-slate-100',
}
export function Button({ look = 'plain', small, busy, icon: Icon, to, className = '', children, ...rest }) {
  const css = `inline-flex items-center justify-center gap-1.5 rounded-lg font-medium whitespace-nowrap disabled:opacity-50 ${small ? 'px-2.5 py-1.5 text-xs' : 'px-3.5 py-2 text-sm'} ${LOOKS[look]} ${className}`
  const body = <>{busy ? <LoaderCircle size={16} className="animate-spin" /> : Icon && <Icon size={small ? 14 : 16} aria-hidden />}{children}</>
  return to ? <Link to={to} className={css} {...rest}>{body}</Link> : <button type="button" className={css} disabled={busy} {...rest}>{body}</button>
}

const TONES = {
  green: 'bg-green-50 text-green-800 ring-green-200', red: 'bg-red-50 text-red-800 ring-red-200', amber: 'bg-amber-50 text-amber-800 ring-amber-200',
  blue: 'bg-blue-50 text-blue-800 ring-blue-200', slate: 'bg-slate-100 text-slate-700 ring-slate-200',
}
const TONE_OF = {
  green: 'ACTIVE PAID VERIFIED APPROVED SENT PUBLISHED RESOLVED MATCHED DONE SUCCESS CONNECTED Healthy',
  red: 'SUSPENDED OVERDUE REJECTED FAILED REVERSED EXPIRED ESCALATED P1 DELETED UNMATCHED MISMATCH FAILURE BLOCKED LOCKED CRITICAL AT_RISK',
  amber: 'GRACE DUE PENDING PENDING_VERIFICATION PARTIAL WAITING INVITED P2 SKIPPED MAINTENANCE REOPENED MONITORING QUEUED Watch',
  blue: 'TRIAL ISSUED NEW OPEN IN_PROGRESS SCHEDULED REGISTERED SERVICE',
}
const toneOf = (v) => Object.keys(TONE_OF).find((t) => TONE_OF[t].split(' ').includes(v)) ?? 'slate'
export const Badge = ({ value, tone, children }) =>
  value || children ? <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-inset ${TONES[tone ?? toneOf(value)]}`}>{children ?? words(value)}</span> : <span>–</span>

export const Page = ({ title, crumbs = [], actions, about, children }) => (
  <div className="space-y-5">
    <div className="no-print flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        {crumbs.length > 0 && (
          <nav className="mb-1 flex items-center gap-1 text-sm text-slate-500" aria-label="Breadcrumb">
            {crumbs.map(([label, to]) => <span key={to} className="flex items-center gap-1"><Link to={to} className="hover:text-slate-900">{label}</Link><ChevronRight size={14} aria-hidden /></span>)}
          </nav>
        )}
        <h1 className="flex flex-wrap items-center gap-2 text-xl font-semibold">{title}</h1>
        {about && <p className="mt-1 max-w-3xl text-sm text-slate-500">{about}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
    {children}
  </div>
)
export const Card = ({ title, actions, children, pad = true, className = '' }) => (
  <section className={`card min-w-0 ${className}`}>
    {(title || actions) && <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3"><h2 className="font-semibold">{title}</h2><div className="flex flex-wrap gap-2">{actions}</div></div>}
    <div className={pad ? 'p-4' : ''}>{children}</div>
  </section>
)
export const Tabs = ({ items }) => (
  <nav className="no-print flex gap-1 overflow-x-auto overflow-y-hidden border-b [scrollbar-width:none] md:flex-wrap border-slate-200" aria-label="Sections">
    {items.filter(Boolean).map(([label, to, end = false]) => (
      <NavLink key={to} to={to} end={end} className={({ isActive }) => `-mb-px border-b-2 px-3 py-2 text-sm font-medium whitespace-nowrap ${isActive ? 'border-brand text-brand' : 'border-transparent text-slate-500 hover:text-slate-900'}`}>{label}</NavLink>
    ))}
  </nav>
)
/** Label and value pairs. */
export const Facts = ({ items, cols = 'sm:grid-cols-2 lg:grid-cols-3' }) => (
  <dl className={`grid gap-x-6 gap-y-4 ${cols}`}>
    {items.filter(Boolean).map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-xs text-slate-500">{label}</dt><dd className="mt-0.5 text-sm break-words text-slate-900">{value ?? '–'}</dd></div>)}
  </dl>
)
export const Empty = ({ children = 'Nothing here yet' }) => <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-sm text-slate-500"><Inbox size={26} className="text-slate-300" aria-hidden />{children}</div>
export const Loading = () => <div className="flex justify-center py-12 text-slate-400" role="status" aria-label="Loading"><LoaderCircle className="animate-spin" /></div>
export const Problem = ({ error, retry }) => (
  <div className="flex flex-col items-center gap-3 px-4 py-10 text-center text-sm text-slate-600" role="alert"><TriangleAlert className="text-amber-500" aria-hidden />{error.message}{retry && <Button small onClick={() => retry()}>Try again</Button>}</div>
)
/** Shows loading and error states, then the data. */
export const Ready = ({ query, children }) => (query.data !== undefined ? children(query.data) : query.error ? <Problem error={query.error} retry={query.refetch} /> : <Loading />)
const NOTES = { info: 'border-blue-200 bg-blue-50 text-blue-900', warning: 'border-amber-200 bg-amber-50 text-amber-900', critical: 'border-red-200 bg-red-50 text-red-900' }
export const Note = ({ kind = 'info', children }) => <div className={`rounded-lg border px-4 py-3 text-sm ${NOTES[kind]}`}>{children}</div>
export const CopyLink = ({ value }) => (
  <div className="flex gap-2"><input className="input font-mono text-xs" readOnly value={value} onFocus={(e) => e.target.select()} aria-label="Link" />
    <Button icon={Copy} onClick={() => (navigator.clipboard?.writeText(value) ?? Promise.reject()).then(() => toast('Copied'), () => toast('Select the link and copy it', 'info'))}>Copy</Button></div>
)

/** Small "more actions" menu. items: [label, onClick, danger] */
export function Menu({ items, label = 'More actions' }) {
  const [at, setAt] = useState(null)
  const box = useRef(null)
  const list = items.filter(Boolean)
  useEffect(() => {
    if (!at) return
    const close = (e) => { if (e.type !== 'keydown' || e.key === 'Escape') setAt(null) }
    const outside = (e) => { if (!box.current?.contains(e.target)) setAt(null) }
    box.current?.querySelector('[role=menuitem]')?.focus()
    window.addEventListener('scroll', close, true)
    window.addEventListener('keydown', close)
    document.addEventListener('pointerdown', outside)
    return () => { window.removeEventListener('scroll', close, true); window.removeEventListener('keydown', close); document.removeEventListener('pointerdown', outside) }
  }, [at])
  if (!list.length) return null
  const open = (e) => {
    const r = e.currentTarget.getBoundingClientRect()
    const up = r.bottom + list.length * 38 > window.innerHeight
    setAt({ right: Math.max(8, window.innerWidth - r.right), ...(up ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }) })
  }
  return (
    <span ref={box} className="inline-block" onClick={(e) => e.stopPropagation()}>
      <button type="button" aria-label={label} aria-haspopup="menu" aria-expanded={Boolean(at)} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100" onClick={(e) => (at ? setAt(null) : open(e))}><MoreHorizontal size={18} /></button>
      {at && (
        <div role="menu" style={at} className="fixed z-40 min-w-44 rounded-lg border border-slate-200 bg-white py-1 text-left shadow-lg">
          {list.map(([text, go, danger]) => <button key={text} type="button" role="menuitem" className={`block w-full px-3 py-2 text-left text-sm hover:bg-slate-50 ${danger ? 'text-red-700' : 'text-slate-700'}`} onClick={() => { setAt(null); go() }}>{text}</button>)}
        </div>
      )}
    </span>
  )
}
