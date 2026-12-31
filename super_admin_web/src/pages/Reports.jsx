import { Navigate, useParams, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Download, Plus, Printer } from 'lucide-react'
import { act, getFile, run } from '../lib/api.js'
import { useMe } from '../lib/me.js'
import { date, dateTime, daysAgo, number, today, words } from '../lib/format.js'
import { Badge, Button, Card, Note, Page, Ready, Tabs } from '../ui/kit.jsx'
import { Rows } from '../ui/DataTable.jsx'
import { Chart, Stats } from '../ui/charts.jsx'

function Frame({ children, ...rest }) {
  const { can } = useMe()
  const { data = [] } = useQuery({ queryKey: ['/reports'] })
  return <Page {...rest}><Tabs items={[...data.map((r) => [r.title, `/reports/${r.key}`]), can('reports.export') && ['Scheduled', '/reports/schedules'], ['What numbers mean', '/reports/definitions']]} />{children}</Page>
}
export function ReportHome() {
  const query = useQuery({ queryKey: ['/reports'] })
  return <Ready query={query}>{(list) => <Navigate replace to={`/reports/${list[0]?.key ?? 'definitions'}`} />}</Ready>
}

const cell = (v) => (typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? date(v) : typeof v === 'number' ? number(v) : words(v))
export const Report = () => {
  const { key } = useParams()
  // A new key starts fresh, so one report never shows the numbers of another.
  return <ReportView key={key} name={key} />
}
function ReportView({ name: key }) {
  const { can } = useMe()
  const [search, setSearch] = useSearchParams()
  const params = Object.fromEntries(search)
  const query = useQuery({ queryKey: [`/reports/${key}`, params], placeholderData: keepPreviousData })
  const { data: o } = useQuery({ queryKey: ['/schools/options'] })
  const { data: plans } = useQuery({ queryKey: ['/plans'], enabled: can('subscriptions.view', 'modules.view') })
  const set = (next) => setSearch(Object.fromEntries(Object.entries({ ...params, ...next }).filter(([, v]) => v)), { replace: true })
  const pick = (name, label, options) => options && <select aria-label={label} className="input w-auto" value={params[name] ?? ''} onChange={(e) => set({ [name]: e.target.value })}><option value="">{label}: all</option>{options.map(([v, l = v]) => <option key={v} value={v}>{l}</option>)}</select>
  return (
    <Frame title={query.data?.title ?? 'Report'} about={query.data && `As of ${dateTime(query.data.asOf)}. Changes compare with the period just before. Test schools are left out.`} actions={<>
      <Button icon={Printer} onClick={() => window.print()}>Print</Button>{can('reports.export') && <Button icon={Download} onClick={() => getFile(`/reports/${key}`, { params: { ...params, format: 'csv' } })}>Download table</Button>}</>}>
      <div className="no-print flex flex-wrap items-center gap-2">
        {['from', 'to'].map((k) => <label key={k} className="flex items-center gap-1.5 text-xs text-slate-500">{k === 'from' ? 'From' : 'To'}<input type="date" max={today()} className="input w-auto" value={params[k] ?? (k === 'from' ? `${today().slice(0, 8)}01` : today())} onChange={(e) => set({ [k]: e.target.value })} /></label>)}
        <Button small look="quiet" onClick={() => set({ from: daysAgo(89), to: today() })}>Last 90 days</Button><Button small look="quiet" onClick={() => set({ from: daysAgo(364), to: today() })}>Last 12 months</Button>
        {pick('plan', 'Plan', plans?.map((p) => [p.key, p.name]))}{pick('state', 'State', o?.states.map((s) => [s]))}{o?.boards.length > 1 && pick('board', 'Board', o.boards.map((s) => [s]))}
      </div>
      <Ready query={query}>{(d) => (
        <>
          <Stats items={d.kpis} />
          {d.note && <Note>{d.note}</Note>}
          {d.charts.length > 0 && <div className="grid items-start gap-4 lg:grid-cols-2">{d.charts.map((c) => <Chart key={c.title} {...c} />)}</div>}
          <Card title={d.table.title ?? 'Details'} pad={false}><Rows rowKey={(r) => r.i} link={(r) => d.table.links?.[r.i]} rows={d.table.rows.map((r, i) => ({ i, r }))} columns={d.table.columns.map((label, i) => ({ label, wrap: i === 0, right: typeof d.table.rows[0]?.[i] === 'number', render: ({ r }) => (['Status', 'Level', 'Priority'].includes(label) ? <Badge value={r[i]}>{r[i] === 'At risk' ? 'At risk' : undefined}</Badge> : cell(r[i])) }))} /></Card>
        </>
      )}</Ready>
    </Frame>
  )
}

export function Schedules() {
  const query = useQuery({ queryKey: ['/reports/schedules'] })
  const { data: reports = [] } = useQuery({ queryKey: ['/reports'] })
  const { data: team = [] } = useQuery({ queryKey: ['/users/names'] })
  const add = () => act({ title: 'Schedule a report', url: '/reports/schedules', done: 'Report scheduled', fields: [{ name: 'report', label: 'Report', type: 'select', required: true, options: reports.map((r) => ({ value: r.key, label: r.title })) }, { name: 'frequency', label: 'How often', type: 'select', required: true, options: ['DAILY', 'WEEKLY', 'MONTHLY'] }, { name: 'userIds', label: 'Send to', type: 'many', required: true, options: team.map((u) => ({ value: u.id, label: u.name })), hint: 'Only people who may see this report' }] })
  return (
    <Frame title="Scheduled reports" about="A summary is emailed at 8 AM India time." actions={<Button look="primary" icon={Plus} onClick={add}>Schedule a report</Button>}>
      <Card pad={false}><Ready query={query}>{(rows) => <Rows rows={rows} empty="No scheduled reports" columns={[{ label: 'Report', render: (s) => reports.find((r) => r.key === s.report)?.title ?? s.report }, { label: 'How often', render: (s) => words(s.frequency) }, { label: 'Sent to', wrap: true, render: (s) => s.userIds.map((id) => team.find((u) => u.id === id)?.name).filter(Boolean).join(', ') || 'Nobody' }, { label: 'Next', render: (s) => dateTime(s.nextRunAt) }, { label: 'Last sent', render: (s) => dateTime(s.lastRunAt) }]} actions={(s) => [['Stop', () => run('delete', `/reports/schedules/${s.id}`, null, 'Schedule removed'), true]]} />}</Ready></Card>
    </Frame>
  )
}
export function Definitions() {
  const query = useQuery({ queryKey: ['/reports/definitions'] })
  return <Frame title="What the numbers mean"><Card pad={false}><Ready query={query}>{(rows) => <Rows rowKey={(r) => r.key} rows={rows} columns={[{ label: 'Number', render: (r) => <span className="font-medium text-slate-900">{r.label}</span> }, { label: 'Meaning', wrap: true, key: 'text' }]} />}</Ready></Card></Frame>
}
