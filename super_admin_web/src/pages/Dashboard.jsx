import { useState } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { CircleCheck, RefreshCw, TriangleAlert } from 'lucide-react'
import { useMe } from '../lib/me.js'
import { actionName, date, dateTime, daysAgo, hours, number, today } from '../lib/format.js'
import { Badge, Button, Card, Empty, Facts, Page, Ready } from '../ui/kit.jsx'
import { Chart, Stats } from '../ui/charts.jsx'

const PERIODS = { month: ['This month', () => ({})], d30: ['Last 30 days', () => ({ from: daysAgo(29), to: today() })], d90: ['Last 90 days', () => ({ from: daysAgo(89), to: today() })], d365: ['Last 12 months', () => ({ from: daysAgo(364), to: today() })] }
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)

export default function Dashboard() {
  const { user } = useMe()
  const [period, setPeriod] = useState('month')
  const query = useQuery({ queryKey: ['/dashboard', PERIODS[period][1]()], refetchInterval: 300_000, placeholderData: keepPreviousData })
  return (
    <Page title={`Hello, ${user.name.split(' ')[0]}`} about={query.data && `Updated ${dateTime(query.data.asOf)}. Test schools are left out.`} actions={<>
      <select aria-label="Period" className="input w-auto" value={period} onChange={(e) => setPeriod(e.target.value)}>{Object.entries(PERIODS).map(([k, [label]]) => <option key={k} value={k}>{label}</option>)}</select>
      <Button icon={RefreshCw} busy={query.isFetching} onClick={() => query.refetch()}>Refresh</Button>
    </>}>
      <Ready query={query}>{(d) => (
        <>
          <Card title="Needs attention" pad={false}>
            {d.alerts.length ? (
              <ul className="max-h-80 divide-y divide-slate-100 overflow-auto">
                {d.alerts.map((a) => <li key={a.title}><Link to={a.link} className="flex items-start gap-3 px-4 py-2.5 text-sm hover:bg-slate-50"><TriangleAlert size={17} className={`mt-0.5 shrink-0 ${a.level === 'critical' ? 'text-red-600' : 'text-amber-500'}`} aria-label={a.level === 'critical' ? 'Urgent' : 'Warning'} /><span><span className="font-medium text-slate-900">{a.title}</span>{a.detail && <span className="block text-slate-500">{isDate(a.detail) ? date(a.detail) : a.detail}</span>}</span></Link></li>)}
              </ul>
            ) : <p className="flex items-center gap-2 p-4 text-sm"><CircleCheck size={18} className="text-green-600" aria-hidden />Nothing is waiting for you.</p>}
          </Card>
          {d.kpis.length > 0 && <Stats items={d.kpis} />}
          {d.revenue && <Stats items={d.revenue} />}
          <div className="grid gap-4 lg:grid-cols-2">
            {d.mrrTrend && <Chart title="Monthly recurring revenue, last 6 months" kind="line" type="money" data={d.mrrTrend} />}
            {d.byStatus && <Chart title="Schools by status" data={d.byStatus} />}
            {d.byPlan && <Chart title="Schools by plan" data={d.byPlan} />}
            {d.byState && <Chart title="Schools by state" data={d.byState} />}
            {d.renewals && <Card title="Renewals" actions={<Button small to="/subscriptions?due=30">See list</Button>}><Facts cols="grid-cols-2 sm:grid-cols-3" items={[['Due in 7 days', d.renewals.d7], ['Due in 15 days', d.renewals.d15], ['Due in 30 days', d.renewals.d30], ['In grace period', d.renewals.grace], ['Expired', d.renewals.expired]]} /></Card>}
            {d.support && <Card title="Support" actions={<Button small to="/support">Open tickets</Button>}><Facts cols="grid-cols-2 sm:grid-cols-3" items={[['Open tickets', d.support.open], ['Critical or high', d.support.urgent], ['Past target time', d.support.breached], ['Assigned to me', d.support.mine], ['Average first reply', hours(d.support.firstResponse)]]} /></Card>}
            {d.system && <Card title="System" actions={<Button small to="/settings/integrations">Integrations</Button>}>
              <ul className="mb-4 space-y-2 text-sm">{d.system.integrations.map((i) => <li key={i.key} className="flex justify-between gap-3"><span>{i.name}</span>{!i.ready ? <Badge tone="amber">Not set up</Badge> : i.ok === false ? <Badge tone="red">Not working</Badge> : i.ok ? <Badge tone="green">Working</Badge> : <Badge>Not tested</Badge>}</li>)}</ul>
              <Facts cols="grid-cols-2 sm:grid-cols-4" items={[['Failed messages today', d.system.failedMessages], ['Active school users', number(d.system.activeUsers)], ['Storage used', `${number(d.system.storageMb / 1024)} GB`], ['SMS used', number(d.system.smsUsed)]]} />
            </Card>}
            {d.activity && <Card title="Recent activity">{d.activity.length ? <ul className="space-y-3 text-sm">{d.activity.map((a) => <li key={a.id}><span className="text-slate-900">{actionName(a.action)}</span>{a.school && <> for <Link className="link" to={`/schools/${a.schoolId}`}>{a.school}</Link></>}<span className="block text-xs text-slate-500">{a.userName}, {dateTime(a.at)}</span></li>)}</ul> : <Empty />}</Card>}
          </div>
        </>
      )}</Ready>
    </Page>
  )
}
