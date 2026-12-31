import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { act, announce, http, REASON, run } from '../lib/api.js'
import { useMe } from '../lib/me.js'
import { actionName, count, date, dateTime, words } from '../lib/format.js'
import { Badge, Button, Card, Note, Page, Ready, Tabs } from '../ui/kit.jsx'
import { Rows } from '../ui/DataTable.jsx'
import PageForm from '../ui/PageForm.jsx'

const Frame = ({ children, ...rest }) => {
  const { can } = useMe()
  return <Page {...rest}><Tabs items={[['Catalog', '/modules', true], ['Exceptions', '/modules/exceptions'], can('modules.catalog') && ['Bulk change', '/modules/bulk'], ['Beta features', '/modules/features']]} />{children}</Page>
}
const schoolOptions = { url: '/schools/options', map: (o) => o.schools.map((s) => ({ value: s.id, label: `${s.name} (${s.code})` })) }
const moduleOptions = { url: '/modules', map: (l) => l.filter((m) => m.group !== 'CORE').map((m) => ({ value: m.key, label: m.name })) }
const endsAt = { name: 'endsAt', label: 'End date', type: 'date', endOfDay: true, hint: 'Leave empty for no end date' }

export function Catalog() {
  const { can } = useMe()
  const query = useQuery({ queryKey: ['/modules'] })
  const edit = (m, all) => act({ title: `Edit ${m.name}`, method: 'patch', url: `/modules/${m.key}`, initial: m, fields: [{ name: 'name', label: 'Name', required: true }, { name: 'description', label: 'Description', required: true }, { name: 'needs', label: 'Needs these modules', type: 'many', options: all.filter((x) => x.key !== m.key).map((x) => ({ value: x.key, label: x.name })) }, REASON] })
  const maintain = (m) => act({ title: m.maintenance ? `Bring ${m.name} back` : `Turn off ${m.name} for maintenance`, url: `/modules/${m.key}/maintenance`, extra: { on: !m.maintenance }, danger: !m.maintenance, submitLabel: m.maintenance ? 'Bring back' : 'Turn off for all schools', fields: [...(m.maintenance ? [] : [{ name: 'notice', label: 'Message for schools', type: 'textarea' }]), REASON] })
  return (
    <Frame title="Modules" about="Core modules are always on. Plans, add-ons and exceptions decide the rest.">
      <Card pad={false}><Ready query={query}>{(all) => <Rows rowKey={(m) => m.key} rows={all} columns={[
        { label: 'Module', wrap: true, render: (m) => <><span className="font-medium text-slate-900">{m.name}</span> {m.maintenance && <Badge value="MAINTENANCE" />}<span className="block text-xs text-slate-500">{m.description}</span></> },
        { label: 'Group', render: (m) => <Badge>{words(m.group)}</Badge> }, { label: 'Needs', wrap: true, render: (m) => m.needs.map((n) => all.find((x) => x.key === n)?.name).join(', ') || '–' }, { label: 'Schools', right: true, key: 'schools' }, { label: 'Using it', right: true, key: 'using' }]}
        actions={(m) => [can('modules.catalog') && ['Edit', () => edit(m, all)], can('modules.flags', 'modules.catalog') && [m.maintenance ? 'End maintenance' : 'Turn off for maintenance', () => maintain(m), !m.maintenance]]} />}</Ready></Card>
    </Frame>
  )
}

/** Modules of one school, with the reason each one is on or off. */
export function ModuleAccess({ schoolId }) {
  const { can } = useMe()
  const query = useQuery({ queryKey: [`/modules/schools/${schoolId}`] })
  const change = (m) => act({ title: `Turn ${m.available ? 'off' : 'on'} ${m.name}`, url: `/modules/schools/${schoolId}/override`, extra: { moduleKey: m.key, enabled: !m.available }, submitLabel: m.available ? 'Turn off' : 'Turn on', danger: m.available, done: 'Module changed', text: m.available ? 'The data is kept.' : 'If the plan does not include it, the Owner must approve.', fields: [endsAt, REASON] })
  const end = (m) => act({ title: 'End this exception', url: `/modules/overrides/${m.override.id}/end`, submitLabel: 'End exception', done: 'Exception ended', fields: [REASON] })
  return (
    <Ready query={query}>{(d) => (
      <div className="space-y-4">
        {d.readOnly && <Note kind="warning">This school is read-only at the moment.</Note>}
        <Card title="Module access" pad={false}><Rows rowKey={(m) => m.key} rows={d.modules} columns={[
          { label: 'Module', key: 'name' }, { label: 'Access', render: (m) => <Badge tone={m.available ? 'green' : 'slate'}>{m.available ? 'On' : 'Off'}</Badge> }, { label: 'Why', wrap: true, render: (m) => <>{m.source}{m.override?.endsAt && ` until ${date(m.override.endsAt)}`}</> }, { label: 'Used', render: (m) => (d.usage?.modulesUsed.includes(m.key) ? 'Yes' : 'Not yet') }]}
          actions={can('modules.request', 'modules.override') ? (m) => m.group === 'CORE' ? [] : [[m.available ? 'Turn off' : 'Turn on', () => change(m), m.available], m.override && can('modules.override') && ['End exception', () => end(m)]] : undefined} /></Card>
        <Card title="Changes" pad={false}><Rows rows={d.history} empty="No changes yet" columns={[{ label: 'When', render: (h) => dateTime(h.at) }, { label: 'Module', render: (h) => d.modules.find((m) => m.key === h.entityId)?.name ?? h.entityId }, { label: 'Change', render: (h) => actionName(h.action) }, { label: 'Who', key: 'userName' }, { label: 'Reason', wrap: true, render: (h) => h.reason ?? '–' }]} /></Card>
      </div>
    )}</Ready>
  )
}

export function Exceptions() {
  const { can } = useMe()
  const query = useQuery({ queryKey: ['/modules/overrides/all'] })
  const { data: catalog = [] } = useQuery({ queryKey: ['/modules'] })
  return (
    <Frame title="Module exceptions" about="Modules turned on or off for one school, outside its plan. Open a school to add one.">
      <Card pad={false}><Ready query={query}>{(rows) => <Rows rows={rows} empty="No exceptions" link={(o) => `/schools/${o.schoolId}/modules`} columns={[
        { label: 'School', wrap: true, render: (o) => o.school.name }, { label: 'Module', render: (o) => catalog.find((m) => m.key === o.moduleKey)?.name ?? o.moduleKey }, { label: 'Turned', render: (o) => <Badge tone={o.enabled ? 'green' : 'slate'}>{o.enabled ? 'On' : 'Off'}</Badge> }, { label: 'Ends', render: (o) => (o.endsAt ? date(o.endsAt) : 'No end date') }, { label: 'Reason', wrap: true, key: 'reason' }, { label: 'Approved by', key: 'approvedBy' }]}
        actions={can('modules.override') ? (o) => [['End exception', () => act({ title: 'End this exception', url: `/modules/overrides/${o.id}/end`, submitLabel: 'End exception', done: 'Exception ended', fields: [REASON] })]] : undefined} />}</Ready></Card>
    </Frame>
  )
}

export function Bulk() {
  const [plan, setPlan] = useState(null)
  const [busy, setBusy] = useState(false)
  const preview = async (v) => {
    const body = { ...v, enabled: v.enabled === 'on' }
    setPlan({ body, ...(await http.post('/modules/bulk', body)).data })
  }
  const apply = async () => {
    setBusy(true)
    const out = await run('post', '/modules/bulk', { ...plan.body, apply: true }, false)
    setBusy(false)
    if (out) { announce({}, `Changed for ${count(out.affected, 'school')}`); setPlan(null) }
  }
  return (
    <Frame title="Bulk change" about="Turn one module on or off for many schools. You see the effect before anything changes.">
      <Card className="max-w-2xl"><PageForm submitLabel="Show the effect" submit={preview} fields={[{ name: 'moduleKey', label: 'Module', type: 'select', options: moduleOptions, required: true, half: true }, { name: 'enabled', label: 'Change', type: 'select', required: true, half: true, options: [{ value: 'on', label: 'Turn on' }, { value: 'off', label: 'Turn off' }] }, { name: 'schoolIds', label: 'Schools', type: 'many', options: schoolOptions, required: true }, endsAt, REASON]} /></Card>
      {plan && <Card title={`${plan.affected} of ${plan.schools.length} schools will change`} pad={false} actions={plan.affected > 0 && <Button small look="primary" busy={busy} onClick={apply}>Apply to {plan.affected}</Button>}><Rows rowKey={(s) => s.schoolId} rows={plan.schools} columns={[{ label: 'School', key: 'name' }, { label: 'Effect', wrap: true, render: (s) => s.problem ?? 'Will change' }]} /></Card>}
    </Frame>
  )
}

export function Features() {
  const { can } = useMe()
  const query = useQuery({ queryKey: ['/flags'] })
  const fields = [{ name: 'name', label: 'Name', required: true }, { name: 'description', label: 'What it does', type: 'textarea', required: true }, { name: 'enabledAll', type: 'checkbox', label: 'On for all schools' }, { name: 'schoolIds', label: 'Or only for these schools', type: 'many', options: schoolOptions, show: (v) => !v.enabledAll }]
  return (
    <Frame title="Beta features" about="Try new features with a few schools before everyone gets them." actions={can('modules.flags') && <Button look="primary" icon={Plus} onClick={() => act({ title: 'Add feature', url: '/flags', fields })}>Add feature</Button>}>
      <Card pad={false}><Ready query={query}>{(rows) => <Rows rowKey={(f) => f.key} rows={rows} empty="No beta features" columns={[{ label: 'Feature', wrap: true, render: (f) => <><span className="font-medium text-slate-900">{f.name}</span><span className="block text-xs text-slate-500">{f.description}</span></> }, { label: 'On for', render: (f) => (f.enabledAll ? 'All schools' : count(f.schoolIds.length, 'school')) }, { label: 'Changed', render: (f) => date(f.updatedAt) }]} actions={can('modules.flags') ? (f) => [['Edit', () => act({ title: f.name, method: 'put', url: `/flags/${f.key}`, initial: f, fields })]] : undefined} />}</Ready></Card>
    </Frame>
  )
}
