import { useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { act, REASON, run } from '../lib/api.js'
import { openView } from '../lib/overlay.js'
import { useMe } from '../lib/me.js'
import { date, money, number, today, words } from '../lib/format.js'
import { Badge, Button, Card, Facts, Menu, Note, Page, Ready, Tabs } from '../ui/kit.jsx'
import DataTable, { Rows } from '../ui/DataTable.jsx'

const Frame = ({ children, ...rest }) => <Page {...rest}><Tabs items={[['Subscriptions', '/subscriptions', true], ['Plans', '/subscriptions/plans'], ['Add-ons', '/subscriptions/add-ons'], ['Coupons', '/subscriptions/coupons']]} />{children}</Page>
const LIMITS = { students: 'Students', staff: 'Staff', branches: 'Branches', storageGb: 'Storage (GB)', smsCredits: 'SMS a month' }

export function SubscriptionList() {
  const { can } = useMe()
  const { data: plans = [] } = useQuery({ queryKey: ['/plans'] })
  return (
    <Frame title="Subscriptions" about="Open a school to change its plan.">
      <DataTable url="/subscriptions" search="Search school" exportable link={(s) => `/schools/${s.school.id}/plan`} empty="No subscriptions yet"
        filters={[{ name: 'status', label: 'Status', options: ['PENDING', 'TRIAL', 'ACTIVE', 'DUE', 'GRACE', 'EXPIRED', 'CANCELLED'] }, { name: 'plan', label: 'Plan', options: plans.map((p) => [p.key, p.name]) }, { name: 'due', label: 'Renewal', options: [['7', 'Due in 7 days'], ['15', 'Due in 15 days'], ['30', 'Due in 30 days']] }]}
        columns={[{ label: 'School', wrap: true, render: (s) => <><span className="font-medium text-slate-900">{s.school.name}</span> {s.school.isTest && <Badge>Test</Badge>}<span className="block text-xs text-slate-500">{s.school.code}</span></> }, { label: 'Plan', render: (s) => <>{s.plan}{s.addOns > 0 && <span className="text-slate-500"> + {s.addOns} add-on{s.addOns > 1 ? 's' : ''}</span>}</> }, { label: 'Billing', render: (s) => words(s.cycle) }, { label: 'Status', render: (s) => <Badge value={s.status} /> }, { label: 'Ends or renews', render: (s) => date(s.status === 'TRIAL' ? s.trialEndsAt : s.periodEnd) }, { label: 'Next', render: (s) => (s.cancelAt ? 'Ends' : s.nextPlanId ? 'Plan changes' : s.autoRenew ? 'Renews' : 'No renewal') }, can('reports.revenue') && { label: 'MRR', right: true, render: (s) => money(s.mrr) }]} />
    </Frame>
  )
}

const n = (name, label, more) => ({ name, label, type: 'number', required: true, half: true, min: 1, ...more })
const m = (name, label, more) => ({ name, label, type: 'money', required: true, half: true, ...more })
const planFields = [
  { name: 'name', label: 'Name', required: true, half: true }, { name: 'supportLevel', label: 'Support', type: 'select', required: true, half: true, options: ['STANDARD', 'PRIORITY'], value: 'STANDARD' }, { name: 'description', label: 'Description', required: true },
  m('monthly', 'Price per month'), m('quarterly', 'Price per 3 months'), m('annual', 'Price per year'), m('setupFee', 'One-time setup fee'),
  n('students', 'Student limit'), n('staff', 'Staff limit'), n('branches', 'Branch limit'), n('storageGb', 'Storage (GB)'), n('smsCredits', 'SMS a month', { min: 0 }),
  { name: 'whiteLabel', type: 'checkbox', label: 'School can use its own branding and domain' },
  { name: 'modules', label: 'Modules', type: 'checks', required: true, hint: 'Core modules are always included', options: { url: '/modules', map: (l) => l.filter((x) => x.group !== 'CORE').map((x) => ({ value: x.key, label: x.name })) } },
]

export function Plans() {
  const { can } = useMe()
  const query = useQuery({ queryKey: ['/plans'] })
  const { data: modules = [] } = useQuery({ queryKey: ['/modules'] })
  const create = () => act({ title: 'New plan', wide: true, url: '/plans', submitLabel: 'Save draft', done: 'Draft plan saved', fields: planFields })
  const custom = () => act({ title: 'Custom plan for one school', wide: true, url: '/plans/custom', submitLabel: 'Ask for approval', done: 'Custom plan ready', fields: [{ name: 'schoolId', label: 'School', type: 'search', required: true, options: { url: '/schools/options', map: (o) => o.schools.map((s) => ({ value: s.id, label: `${s.name} (${s.code})` })) } }, ...planFields, REASON] })
  const edit = (p) => act({ title: `Change ${p.name}`, wide: true, method: 'put', url: `/plans/${p.id}`, extra: p.isTrial ? { monthly: 0, quarterly: 0, annual: 0, setupFee: 0 } : undefined, initial: { ...p.current, name: p.name, description: p.description, supportLevel: p.supportLevel, whiteLabel: p.whiteLabel }, text: p.isTrial ? 'The change is for new trials. Schools already on trial keep what they started with.' : p.schools ? 'Schools keep their current terms until they renew.' : undefined, fields: [...planFields.filter((f) => !p.isTrial || f.type !== 'money'), { name: 'effectiveFrom', label: 'Starts on', type: 'date', hint: 'Leave empty to start now' }, REASON] })
  const versions = (p) => openView(`${p.name}: versions`, <Rows rows={p.versions} columns={[{ label: 'Version', key: 'version' }, { label: 'From', render: (v) => date(v.effectiveFrom) }, { label: 'Monthly', right: true, render: (v) => money(v.monthly) }, { label: 'Yearly', right: true, render: (v) => money(v.annual) }, { label: 'Schools', right: true, render: (v) => v._count.subscriptions }, { label: 'By', key: 'createdBy' }]} />, true)
  return (
    <Frame title="Plans" actions={<>{can('subscriptions.manage') && <Button onClick={custom}>Custom plan</Button>}{can('plans.edit') && <Button look="primary" icon={Plus} onClick={create}>New plan</Button>}</>}>
      <Ready query={query}>{(plans) => <>
        {plans.every((p) => p.isTrial || p.status !== 'PUBLISHED') && <Note kind="warning">No paid plan is published yet. The plans below are examples. Check the prices and limits, then publish them to start selling.</Note>}
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {plans.map((p) => (
            <Card key={p.id} title={<span className="flex flex-wrap items-center gap-2">{p.name}{p.isTrial ? <Badge tone="blue">New trials use this</Badge> : <Badge value={p.status} />}{p.isCustom && <Badge>Custom</Badge>}</span>} actions={<Menu items={[
              can('plans.edit') && p.status !== 'RETIRED' && !p.isCustom && ['Edit', () => edit(p)], ['Versions', () => versions(p)],
              can('plans.edit') && p.status !== 'PUBLISHED' && ['Publish', () => run('post', `/plans/${p.id}/status`, { status: 'PUBLISHED' }, 'Plan published')], can('plans.edit') && p.status === 'PUBLISHED' && !p.isTrial && ['Retire', () => act({ title: `Retire ${p.name}`, url: `/plans/${p.id}/status`, extra: { status: 'RETIRED' }, submitLabel: 'Retire', danger: true, text: `New schools cannot buy it. The schools on it now (${p.schools}) keep it.` }), true],
              can('plans.edit') && p.status === 'DRAFT' && ['Delete', () => act({ title: `Delete ${p.name}`, method: 'delete', url: `/plans/${p.id}`, submitLabel: 'Delete', danger: true, done: 'Plan deleted', text: 'This draft is removed for good.' }), true]]} />}>
              <p className="text-sm text-slate-500">{p.description}</p>
              <p className="my-3"><span className="text-2xl font-semibold text-slate-900">{p.isTrial ? 'Free' : money(p.current.monthly)}</span> <span className="text-sm text-slate-500">{p.isTrial ? `for ${p.trialDays} days` : 'a month'}</span></p>
              <Facts cols="grid-cols-2" items={[...(p.isTrial ? [] : [['Per 3 months', money(p.current.quarterly)], ['Per year', money(p.current.annual)], ['Setup fee', money(p.current.setupFee)]]), ['Schools on it', p.schools], ...Object.entries(LIMITS).map(([k, label]) => [label, number(p.current[k])]), ['Support', words(p.supportLevel)]]} />
              <details className="mt-4 text-sm"><summary className="font-medium text-slate-900">{p.current.modules.length} modules</summary><p className="mt-1">{p.current.modules.map((k) => modules.find((x) => x.key === k)?.name ?? k).join(', ')}</p></details>
              {p.upcoming && <div className="mt-4"><Note>New terms from {date(p.upcoming.effectiveFrom)}{!p.isTrial && `: ${money(p.upcoming.monthly)} a month`}.</Note></div>}
            </Card>
          ))}
        </div>
      </>}</Ready>
    </Frame>
  )
}

export function AddOns() {
  const { can } = useMe()
  const query = useQuery({ queryKey: ['/addons'] })
  const { data: modules = [] } = useQuery({ queryKey: ['/modules'] })
  const add = () => act({ title: 'New add-on', url: '/addons', done: 'Add-on created', map: ({ gives, ...v }) => ({ ...v, limitQty: v.limitQty ?? 0, moduleKey: gives === 'module' ? v.moduleKey : null, limitKey: gives === 'limit' ? v.limitKey : null }), fields: [
    { name: 'name', label: 'Name', required: true }, m('monthly', 'Price per month', { half: false }), { name: 'gives', label: 'It gives', type: 'select', required: true, value: 'module', options: [{ value: 'module', label: 'A module' }, { value: 'limit', label: 'A higher limit' }] },
    { name: 'moduleKey', label: 'Module', type: 'select', required: true, show: (v) => v.gives === 'module', options: { url: '/modules', map: (l) => l.filter((x) => x.group !== 'CORE').map((x) => ({ value: x.key, label: x.name })) } },
    { name: 'limitKey', label: 'Limit', type: 'select', required: true, half: true, show: (v) => v.gives === 'limit', options: Object.entries(LIMITS).map(([value, label]) => ({ value, label })) }, n('limitQty', 'Adds', { show: (v) => v.gives === 'limit' })] })
  return (
    <Frame title="Add-ons" actions={can('plans.edit') && <Button look="primary" icon={Plus} onClick={add}>New add-on</Button>}>
      <Card pad={false}><Ready query={query}>{(rows) => <Rows rows={rows} columns={[{ label: 'Name', key: 'name' }, { label: 'Gives', render: (a) => (a.moduleKey ? modules.find((x) => x.key === a.moduleKey)?.name ?? a.moduleKey : `${number(a.limitQty)} more: ${LIMITS[a.limitKey]}`) }, { label: 'Per month', right: true, render: (a) => money(a.monthly) }, { label: 'Status', render: (a) => <Badge tone={a.active ? 'green' : 'slate'}>{a.active ? 'For sale' : 'Stopped'}</Badge> }]}
        actions={can('plans.edit') ? (a) => [['Edit', () => act({ title: a.name, method: 'put', url: `/addons/${a.id}`, initial: a, fields: [{ name: 'name', label: 'Name', required: true }, m('monthly', 'Price per month', { half: false }), { name: 'active', type: 'checkbox', label: 'For sale' }] })]] : undefined} />}</Ready></Card>
    </Frame>
  )
}

export function Coupons() {
  const { can } = useMe()
  const query = useQuery({ queryKey: ['/coupons'] })
  const add = () => act({ title: 'New coupon', url: '/coupons', done: 'Coupon created', map: ({ percent, amount, ...v }) => ({ ...v, value: v.kind === 'PERCENT' ? percent : amount }), fields: [
    { name: 'code', label: 'Code', required: true, half: true, hint: '4 to 20 letters and numbers' }, { name: 'kind', label: 'Type', type: 'select', required: true, half: true, value: 'PERCENT', options: [{ value: 'PERCENT', label: 'Percentage' }, { value: 'FIXED', label: 'Fixed amount' }] },
    n('percent', 'Percent off', { max: 100, show: (v) => v.kind === 'PERCENT' }), m('amount', 'Amount off', { show: (v) => v.kind === 'FIXED' }), n('maxUses', 'Can be used', { hint: 'Number of schools' }),
    { name: 'validFrom', label: 'From', type: 'date', required: true, half: true, value: today() }, { name: 'validUntil', label: 'Until', type: 'date', endOfDay: true, required: true, half: true }, REASON] })
  const live = (c) => (!c.active ? 'Stopped' : new Date(c.validUntil) < new Date() ? 'Ended' : c._count.uses >= c.maxUses ? 'Used up' : 'Active')
  return (
    <Frame title="Coupons" about="Large percentages and fixed amounts need the Owner's approval." actions={can('coupons.manage') && <Button look="primary" icon={Plus} onClick={add}>New coupon</Button>}>
      <Card pad={false}><Ready query={query}>{(rows) => <Rows rows={rows} empty="No coupons yet" columns={[{ label: 'Code', render: (c) => <span className="font-mono text-slate-900">{c.code}</span> }, { label: 'Discount', render: (c) => (c.kind === 'PERCENT' ? `${c.value}%` : money(c.value)) }, { label: 'Used', render: (c) => `${c._count.uses} of ${c.maxUses}` }, { label: 'Valid', render: (c) => `${date(c.validFrom)} to ${date(c.validUntil)}` }, { label: 'Status', render: (c) => <Badge tone={live(c) === 'Active' ? 'green' : 'slate'}>{live(c)}</Badge> }, { label: 'By', key: 'createdBy' }]} actions={can('coupons.manage') ? (c) => c.active ? [['Stop', () => run('post', `/coupons/${c.id}/stop`, {}, 'Coupon stopped'), true]] : [] : undefined} />}</Ready></Card>
    </Frame>
  )
}
