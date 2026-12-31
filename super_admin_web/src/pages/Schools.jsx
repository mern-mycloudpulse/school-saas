import { useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { announce, http, run } from '../lib/api.js'
import { openForm } from '../lib/overlay.js'
import { useMe } from '../lib/me.js'
import { adminFields, schoolSections, toSchool } from '../lib/schoolForm.js'
import { date, dateTime, money, number, words } from '../lib/format.js'
import { Badge, Button, Card, Facts, Note, Page, Ready } from '../ui/kit.jsx'
import DataTable, { Rows } from '../ui/DataTable.jsx'
import PageForm from '../ui/PageForm.jsx'

const STATUSES = ['REGISTERED', 'PENDING_VERIFICATION', 'VERIFIED', 'TRIAL', 'ACTIVE', 'GRACE', 'SUSPENDED', 'CANCELLED', 'ARCHIVED', 'DELETED']

function MySupportViews() {
  const navigate = useNavigate()
  const { data = [] } = useQuery({ queryKey: ['/impersonations'] })
  if (!data.length) return null
  const start = async (x) => {
    if (x.status === 'APPROVED' && !(await run('post', `/impersonations/${x.id}/start`, {}, 'Support view started. The school was told.'))) return
    navigate(`/support-view/${x.id}`)
  }
  return <Note>{data.map((x) => <div key={x.id} className="flex flex-wrap items-center justify-between gap-2 py-1"><span>Your support view of <b>{x.school.name}</b> is {x.status === 'ACTIVE' ? `open until ${dateTime(x.expiresAt)}` : 'approved'}.</span><Button small onClick={() => start(x)}>{x.status === 'ACTIVE' ? 'Continue' : 'Start'}</Button></div>)}</Note>
}

export function SchoolList() {
  const { can } = useMe()
  const { data: o } = useQuery({ queryKey: ['/schools/options'] })
  const { data: plans } = useQuery({ queryKey: ['/plans'], enabled: can('subscriptions.view', 'modules.view') })
  return (
    <Page title="Schools" actions={can('schools.create') && <Button look="primary" icon={Plus} to="/schools/new">Add school</Button>}>
      {can('impersonation.start') && <MySupportViews />}
      <DataTable url="/schools" search="Search name, code, city, email" exportable link={(s) => `/schools/${s.id}`} empty="No schools yet. Add the first one."
        filters={[{ name: 'status', label: 'Status', options: STATUSES }, plans && { name: 'plan', label: 'Plan', options: plans.map((p) => [p.key, p.name]) }, o && { name: 'state', label: 'State', options: o.states }, o?.boards.length > 1 && { name: 'board', label: 'Board', options: o.boards }, { name: 'stage', label: 'Onboarding', options: [['incomplete', 'Not finished'], ['complete', 'Finished']] }, { name: 'test', label: 'Test schools', any: 'shown', options: [['no', 'Hidden']] }]}
        columns={[
          { label: 'School', sort: 'name', wrap: true, render: (s) => <><span className="font-medium text-slate-900">{s.name}</span> {s.isTest && <Badge>Test</Badge>} {s.flagged && <Badge tone="red">Check</Badge>}<span className="block text-xs text-slate-500">{s.code}</span></> },
          { label: 'Status', sort: 'status', render: (s) => <Badge value={s.status} /> }, { label: 'Plan', key: 'plan' }, { label: 'Place', sort: 'state', render: (s) => `${s.city}, ${s.state}` },
          { label: 'Students', right: true, render: (s) => number(s.students) }, { label: 'Onboarding', render: (s) => `${s.onboarded} of ${s.steps}` },
          can('reports.revenue') && { label: 'MRR', right: true, render: (s) => money(s.mrr) }, { label: 'Renews', render: (s) => date(s.periodEnd) }, { label: 'Registered', sort: 'createdAt', render: (s) => date(s.createdAt) },
        ]} />
    </Page>
  )
}

export function NewSchool() {
  const navigate = useNavigate()
  const options = useQuery({ queryKey: ['/schools/options'] })
  const send = async (v) => {
    const body = toSchool(v)
    let { data } = await http.post('/schools', body)
    if (data.duplicate) {
      const matches = data.matches
      data = await openForm({ title: 'This school may already exist', submitLabel: 'Add anyway', text: <ul className="space-y-1">{matches.map((m) => <li key={m.id}><a className="link" href={`/schools/${m.id}`} target="_blank" rel="noreferrer">{m.name}</a>, {m.city} ({m.code}, {words(m.status)})</li>)}</ul>, submit: () => http.post('/schools', { ...body, confirmDuplicate: true }).then((r) => r.data) })
      if (!data) return
    }
    announce(data, `School added with code ${data.code}`)
    navigate(`/schools/${data.id}`)
  }
  return (
    <Page title="Add school" crumbs={[['Schools', '/schools']]} about="The school code is created for you. You verify documents and send the School Admin's login link on the next page.">
      <Card className="max-w-3xl">
        <Ready query={options}>{(o) => <PageForm submitLabel="Add school" submit={send} sections={[
          ...schoolSections(o), { title: 'First School Admin', fields: adminFields },
          { title: 'Setup', fields: [
            { name: 'subdomain', label: 'Subdomain', half: true, hint: 'Leave empty to create it from the name' },
            { name: 'isTest', type: 'checkbox', label: 'This is a test school', hint: 'Test schools get no email and stay out of reports.' },
            { name: 'consentBy', label: 'Who gave consent', required: true, half: true, hint: 'The person at the school who agreed to the terms' },
            { name: 'consent', type: 'checkbox', required: true, label: 'The school agreed to the terms and to the use of its data.' },
          ] },
        ]} />}</Ready>
      </Card>
    </Page>
  )
}

const SCREENS = { home: 'Home', profile: 'Profile', modules: 'Modules', billing: 'Billing' }
export function SupportView() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [screen, setScreen] = useState('home')
  const query = useQuery({ queryKey: [`/impersonations/${id}/view`, { screen }], staleTime: 60_000 })
  const end = async () => { if (await run('post', `/impersonations/${id}/end`, {}, 'Support view ended')) navigate('/schools') }
  return (
    <Page title="Support view" crumbs={[['Schools', '/schools']]} actions={<Button look="danger" onClick={end}>End support view</Button>}>
      <Ready query={query}>{({ school, branches, usage, invoices, access, expiresAt }) => (
        <>
          <Note kind="warning">You are looking at <b>{school.name}</b> as its admin. This is read-only, every screen is logged, and it ends at {dateTime(expiresAt)}.</Note>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Screens">{Object.entries(SCREENS).map(([k, label]) => <Button key={k} small look={screen === k ? 'primary' : 'plain'} aria-pressed={screen === k} onClick={() => setScreen(k)}>{label}</Button>)}</div>
          {screen === 'home' && <Card title="Home"><Facts items={[['Status', <Badge key="s" value={school.status} />], ['Students', number(usage?.students ?? 0)], ['Teachers', number(usage?.teachers ?? 0)], ['Staff', number(usage?.staff ?? 0)], ['Parents', number(usage?.parents ?? 0)], ['Last activity', dateTime(usage?.lastActiveAt)]]} /></Card>}
          {screen === 'profile' && <Card title="Profile"><Facts items={[['Name', school.name], ['Code', school.code], ['Type', school.type], ['Board', school.board], ['Phone', school.phone], ['Email', school.email], ['Address', `${school.address}, ${school.city}, ${school.state}`], ['Branches', branches.map((b) => b.name).join(', ')]]} /></Card>}
          {screen === 'modules' && <Card title="Modules" pad={false}><Rows rowKey={(m) => m.key} rows={access.modules} columns={[{ label: 'Module', key: 'name' }, { label: 'Access', render: (m) => <Badge tone={m.available ? 'green' : 'slate'}>{m.available ? 'On' : 'Off'}</Badge> }, { label: 'Why', key: 'source' }]} /></Card>}
          {screen === 'billing' && <Card title="Invoices" pad={false}><Rows rowKey={(i) => i.number} rows={invoices} columns={[{ label: 'Number', key: 'number' }, { label: 'Status', render: (i) => <Badge value={i.status} /> }, { label: 'Due', render: (i) => date(i.dueAt) }, { label: 'Total', right: true, render: (i) => money(i.total) }]} /></Card>}
        </>
      )}</Ready>
    </Page>
  )
}
