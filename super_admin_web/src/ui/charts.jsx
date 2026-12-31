import { useState } from 'react'
import { Link } from 'react-router-dom'
import { TrendingDown, TrendingUp } from 'lucide-react'
import { show, words } from '../lib/format.js'
import { Card, Empty } from './kit.jsx'

const BLUE = '#2563eb'
/** One number with its change against the previous period. The definition shows on hover and focus. */
export function Stat({ item }) {
  const { label, definition, value, type, previous, link } = item
  const diff = previous !== undefined && previous !== null && value !== null ? value - previous : null
  const body = (
    <>
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-slate-900">{show(value, type)}</p>
      {diff !== null && <p className="mt-1 flex items-center gap-1 text-xs text-slate-500">{diff > 0 ? <TrendingUp size={13} aria-hidden /> : diff < 0 ? <TrendingDown size={13} aria-hidden /> : null}{diff === 0 ? 'Same as' : `${diff > 0 ? 'Up' : 'Down'} from`} {diff === 0 ? 'last period' : show(previous, type)}</p>}
    </>
  )
  const css = 'card block min-w-0 p-4'
  return link ? <Link to={link} title={definition} className={`${css} hover:border-slate-300`}>{body}</Link> : <div title={definition} className={css}>{body}</div>
}
export const Stats = ({ items }) => <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">{items.map((i) => <Stat key={i.key} item={i} />)}</div>

/** Horizontal bars in one colour: the length carries the value and every bar has its number. */
export function Bars({ data, type }) {
  const max = Math.max(...data.map((d) => d.value), 0)
  if (!max) return <Empty>No data for this period</Empty>
  return (
    <ul className="space-y-2.5">
      {data.map((d) => (
        <li key={d.label} title={`${words(d.label)}: ${show(d.value, type)}`} className="group">
          <div className="mb-1 flex justify-between gap-3 text-xs"><span className="truncate text-slate-600">{words(d.label)}</span><span className="font-medium text-slate-900 tabular-nums">{show(d.value, type)}</span></div>
          <div className="h-2 rounded bg-slate-100"><div className="h-2 rounded group-hover:opacity-80" style={{ width: `${Math.max((d.value / max) * 100, d.value ? 1 : 0)}%`, background: BLUE }} /></div>
        </li>
      ))}
    </ul>
  )
}

const nice = (max) => { const p = 10 ** Math.floor(Math.log10(max)); return [1, 2, 2.5, 5, 10].find((m) => m * p >= max) * p }
export function Line({ data, type, title }) {
  const [at, setAt] = useState(null)
  const peak = Math.max(...data.map((d) => d.value))
  if (!(peak > 0)) return <Empty>No data for this period</Empty>
  const [W, H, L, B] = [460, 200, 62, 26]
  const top = nice(peak)
  const x = (i) => L + (i * (W - L - 16)) / Math.max(1, data.length - 1)
  const y = (v) => 12 + (1 - v / top) * (H - B - 12)
  const line = data.map((d, i) => `${i ? 'L' : 'M'}${x(i)},${y(d.value)}`).join('')
  const move = (e) => {
    const r = e.currentTarget.getBoundingClientRect()
    const px = ((e.clientX - r.left) / r.width) * W
    setAt(Math.min(data.length - 1, Math.max(0, Math.round(((px - L) / (W - L - 16)) * (data.length - 1)))))
  }
  const step = Math.ceil(data.length / 6)
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`${title}. Latest: ${show(data.at(-1).value, type)}`} tabIndex={0} onPointerMove={move} onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)}
        onKeyDown={(e) => { const go = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (go) { e.preventDefault(); setAt((n) => Math.min(data.length - 1, Math.max(0, (n ?? data.length) + go))) } }}>
        {[0, 0.5, 1].map((f) => <g key={f}><line x1={L} x2={W - 16} y1={y(top * f)} y2={y(top * f)} stroke="#e2e8f0" /><text x={L - 8} y={y(top * f) + 4} textAnchor="end" fontSize="11" fill="#64748b">{show(top * f, type)}</text></g>)}
        {data.map((d, i) => (data.length - 1 - i) % step === 0 && <text key={d.label} x={x(i)} y={H - 6} textAnchor="middle" fontSize="11" fill="#64748b">{d.label}</text>)}
        <path d={`${line}L${x(data.length - 1)},${y(0)}L${x(0)},${y(0)}Z`} fill={BLUE} opacity="0.08" />
        <path d={line} fill="none" stroke={BLUE} strokeWidth="2" strokeLinejoin="round" />
        {at !== null && <line x1={x(at)} x2={x(at)} y1={12} y2={y(0)} stroke="#94a3b8" strokeDasharray="3 3" />}
        <circle cx={x(at ?? data.length - 1)} cy={y(data[at ?? data.length - 1].value)} r="5" fill={BLUE} stroke="#fff" strokeWidth="2" />
      </svg>
      {at !== null && <div className="pointer-events-none absolute top-0 -translate-x-1/2 rounded-md bg-slate-900 px-2 py-1 text-xs whitespace-nowrap text-white" style={{ left: `${Math.min(88, Math.max(12, (x(at) / W) * 100))}%` }}>{data[at].label}: {show(data[at].value, type)}</div>}
    </div>
  )
}
/** A chart with the same numbers available as a table. */
export const Chart = ({ title, data, kind, type }) => (
  <Card title={title}>
    {kind === 'line' ? <Line data={data} type={type} title={title} /> : <Bars data={data} type={type} />}
    {kind === 'line' && <details className="mt-2 text-xs text-slate-500"><summary>Show as table</summary><table className="mt-2 w-full"><tbody>{data.map((d) => <tr key={d.label}><td className="py-0.5">{d.label}</td><td className="text-right tabular-nums">{show(d.value, type)}</td></tr>)}</tbody></table></details>}
  </Card>
)
