import { useState } from 'react'
import { useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Check, Minus, Plus } from 'lucide-react'
import { act, http, REASON, run } from '../lib/api.js'
import { openView, toast } from '../lib/overlay.js'
import { useMe } from '../lib/me.js'
import { count, date, dateTime, money, number, words } from '../lib/format.js'
import { Badge, Button, Card, CopyLink, Empty, Facts, Menu, Note, Page, Ready, Tabs } from '../ui/kit.jsx'
import DataTable, { Rows } from '../ui/DataTable.jsx'
import PageForm from '../ui/PageForm.jsx'

const Frame = ({ children, ...rest }) => {
  const { can } = useMe()
  return <Page {...rest}><Tabs items={[['Team', '/users', true], ['Roles and permissions', '/users/roles'], can('security.view') && ['Signed-in devices', '/users/sessions'], can('security.view', 'audit.view') && ['Login history', '/users/logins']]} />{children}</Page>
}
const showLink = (out) => {
  const link = out?.link ?? out?.result?.link
  if (link) openView('Set-password link', <div className="space-y-3"><p>Email is not working, so share this link yourself. It works once.</p><CopyLink value={link} /></div>)
}
const useRoles = () => { const { data } = useQuery({ queryKey: ['/roles'] }); return (key) => data?.roles.find((r) => r.key === key)?.name ?? words(key) }
const accessFields = [
  { name: 'roles', label: 'Roles', type: 'many', required: true, options: { url: '/roles', map: (d) => d.roles.map((r) => ({ value: r.key, label: r.name })) } },
  { name: 'scope', label: 'Which schools', type: 'select', required: true, value: 'ALL', options: ['ALL', 'ASSIGNED'] },
  { name: 'scopeStates', label: 'Also every school in these states', type: 'many', show: (v) => v.scope === 'ASSIGNED', options: { url: '/schools/options', map: (o) => o.states } },
  { name: 'accessUntil', label: 'Access ends on', type: 'date', endOfDay: true, hint: 'For temporary staff. Leave empty for no end.' },
]

export function Team() {
  const { can } = useMe()
  const roleName = useRoles()
  const { data } = useQuery({ queryKey: ['/roles'] })
  const invite = () => act({ title: 'Invite a team member', url: '/users', submitLabel: 'Invite', done: 'Team member invited', after: showLink, fields: [{ name: 'name', label: 'Full name', required: true }, { name: 'email', label: 'Email', type: 'email', required: true, half: true }, { name: 'phone', label: 'Phone', type: 'tel', required: true, half: true }, ...accessFields, { name: 'reason', label: 'Note', hint: 'Powerful roles need the Owner\'s approval' }] })
  return (
    <Frame title="Users and access" actions={can('users.manage') && <Button look="primary" icon={Plus} onClick={invite}>Invite team member</Button>}>
      <DataTable url="/users" search="Search name or email" exportable link={(u) => `/users/${u.id}`} filters={[{ name: 'status', label: 'Status', options: ['INVITED', 'ACTIVE', 'DEACTIVATED'] }, data && { name: 'role', label: 'Role', options: data.roles.map((r) => [r.key, r.name]) }]}
        columns={[{ label: 'Name', sort: 'name', wrap: true, render: (u) => <><span className="font-medium text-slate-900">{u.name}</span><span className="block text-xs text-slate-500">{u.email}</span></> }, { label: 'Roles', wrap: true, render: (u) => u.roles.map(roleName).join(', ') }, { label: 'Schools', render: (u) => words(u.scope) }, { label: 'Status', sort: 'status', render: (u) => (u.lockedAt ? <Badge value="LOCKED" /> : <Badge value={u.status} />) }, { label: 'Last sign-in', sort: 'lastLoginAt', render: (u) => dateTime(u.lastLoginAt) }, { label: 'Access reviewed', render: (u) => date(u.lastReviewedAt) }]} />
    </Frame>
  )
}

export function Member() {
  const { id } = useParams()
  const { can, user: self } = useMe()
  const roleName = useRoles()
  const query = useQuery({ queryKey: [`/users/${id}`] })
  return (
    <Ready query={query}>{(u) => {
      const own = u.id === self.id
      const manage = can('users.manage')
      const post = (path, form) => act({ url: `/users/${u.id}/${path}`, ...form })
      return (
        <Page crumbs={[['Users and access', '/users']]} title={<>{u.name} <Badge value={u.status} />{u.lockedAt && <Badge value="LOCKED" />}</>} about={u.email} actions={manage && <Menu label="Team member actions" items={[
          ['Edit name and phone', () => act({ title: 'Edit', method: 'patch', url: `/users/${u.id}`, initial: u, fields: [{ name: 'name', label: 'Name', required: true }, { name: 'phone', label: 'Phone', type: 'tel', required: true }] })],
          !own && u.status !== 'DEACTIVATED' && ['Change access', () => post('access', { title: `Change access of ${u.name}`, initial: u, done: 'Access changed', text: 'A change of roles needs the Owner.', fields: [...accessFields, REASON] })],
          can('schools.assign') && u.scope === 'ASSIGNED' && ['Assign schools', () => post('schools', { title: 'Assign schools', initial: { schoolIds: u.assignments.map((a) => a.schoolId) }, done: 'Schools assigned', fields: [{ name: 'schoolIds', label: 'Schools', type: 'many', options: { url: '/schools/options', map: (o) => o.schools.map((s) => ({ value: s.id, label: s.name })) } }, { name: 'until', label: 'Until', type: 'date', endOfDay: true }] })],
          u.status !== 'DEACTIVATED' && [u.status === 'INVITED' ? 'Send invite again' : 'Send password reset link', async () => showLink(await run('post', `/users/${u.id}/invite`, {}, 'Link ready'))],
          u.lockedAt && ['Unlock', () => run('post', `/users/${u.id}/unlock`, {}, 'Account unlocked')],
          !own && ['Record access review', () => post('review', { title: `Review the access of ${u.name}`, done: 'Review saved', fields: [{ name: 'decision', label: 'Decision', type: 'select', required: true, options: [{ value: 'KEEP', label: 'Access is right' }, { value: 'CHANGE', label: 'Access must change' }, { value: 'REMOVE', label: 'Access must end' }] }, { name: 'note', label: 'Note' }] })],
          u.status === 'DEACTIVATED' && ['Activate again', () => post('activate', { title: `Activate ${u.name}`, submitLabel: 'Activate', done: 'Account activated', fields: [REASON] })],
          !own && u.status !== 'DEACTIVATED' && ['Deactivate', () => post('deactivate', { title: `Deactivate ${u.name}`, submitLabel: 'Deactivate', danger: true, done: 'Account deactivated', text: `They are signed out at once. They have ${count(u.openTickets, 'open ticket')} and ${count(u.assignments.length, 'school')}.`, fields: [{ name: 'reassignTo', label: 'Hand the work to', type: 'select', none: 'Nobody', options: { url: '/users/names', map: (l) => l.filter((x) => x.id !== u.id).map((x) => ({ value: x.id, label: x.name })) } }, REASON] }), true]]} />}>
          <Card title="Access"><Facts items={[['Roles', u.roles.map(roleName).join(', ')], ['Schools', words(u.scope)], u.scopeStates.length > 0 && ['States', u.scopeStates.join(', ')], ['Access ends', date(u.accessUntil)], ['Phone', u.phone], ['Last sign-in', dateTime(u.lastLoginAt)], ['Open tickets', u.openTickets], ['Added', date(u.createdAt)]]} /></Card>
          {u.assignments.length > 0 && <Card title="Assigned schools" pad={false}><Rows rows={u.assignments} link={(a) => `/schools/${a.schoolId}`} columns={[{ label: 'School', render: (a) => a.school.name }, { label: 'Code', render: (a) => a.school.code }, { label: 'Until', render: (a) => (a.until ? date(a.until) : 'No end') }]} /></Card>}
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Recent logins" pad={false}><LoginRows rows={u.events} /></Card>
            <Card title="Access reviews" pad={false}><Rows rows={u.reviews} empty="No reviews yet" columns={[{ label: 'When', render: (x) => date(x.at) }, { label: 'Decision', render: (x) => words(x.decision) }, { label: 'By', key: 'reviewer' }, { label: 'Note', wrap: true, render: (x) => x.note ?? '–' }]} /></Card>
          </div>
        </Page>
      )
    }}</Ready>
  )
}

export function Roles() {
  const { can } = useMe()
  const query = useQuery({ queryKey: ['/roles'] })
  const form = (groups, role) => act({
    title: role ? `Edit ${role.name}` : 'New role', wide: true, method: role ? 'put' : 'post', url: role ? `/roles/${role.key}` : '/roles', done: 'Role saved',
    initial: role && { name: role.name, description: role.description, ...Object.fromEntries(Object.entries(groups).map(([g, list]) => [g, role.permissions.filter((p) => p in list)])) },
    map: ({ name, description, reason, ...rest }) => ({ name, description, reason, permissions: Object.values(rest).flat() }),
    fields: [{ name: 'name', label: 'Name', required: true }, { name: 'description', label: 'Description', required: true }, ...Object.entries(groups).map(([g, list]) => ({ name: g, label: g, type: 'checks', options: Object.entries(list).map(([value, label]) => ({ value, label })) })), REASON],
  })
  return (
    <Frame title="Roles and permissions" about="Built-in roles follow the matrix you approved. Create your own role when you need something different." actions={can('roles.manage') && query.data && <Button look="primary" icon={Plus} onClick={() => form(query.data.groups)}>New role</Button>}>
      <Ready query={query}>{({ groups, roles }) => <>
        <Card title="Roles" pad={false}><Rows rowKey={(r) => r.key} rows={roles} columns={[{ label: 'Role', wrap: true, render: (r) => <><span className="font-medium text-slate-900">{r.name}</span><span className="block text-xs text-slate-500">{r.description}</span></> }, { label: 'Type', render: (r) => <Badge>{r.isSystem ? 'Built-in' : 'Custom'}</Badge> }, { label: 'Permissions', right: true, render: (r) => r.permissions.length }, { label: 'People', right: true, key: 'users' }]} actions={can('roles.manage') ? (r) => r.isSystem ? [] : [['Edit', () => form(groups, r)]] : undefined} /></Card>
        <Card title="Permission matrix" pad={false}>
          <div className="max-h-[75dvh] overflow-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-xs text-slate-600"><th className="sticky top-0 left-0 z-10 min-w-56 bg-white px-4 py-3 text-left font-medium">Permission</th>{roles.map((r) => <th key={r.key} className="sticky top-0 min-w-24 bg-white px-2 py-3 font-medium">{r.name}</th>)}</tr></thead>
              {Object.entries(groups).map(([g, list]) => (
                <tbody key={g}>
                  <tr><th colSpan={roles.length + 1} className="bg-slate-50 px-4 py-2 text-left text-xs font-semibold text-slate-900"><span className="sticky left-4">{g}</span></th></tr>
                  {Object.entries(list).map(([p, label]) => <tr key={p} className="border-t border-slate-100"><th scope="row" className="sticky left-0 bg-white px-4 py-2 text-left font-normal">{label}</th>{roles.map((r) => <td key={r.key} className="px-2 text-center">{r.permissions.includes(p) ? <Check size={17} className="mx-auto text-green-700" aria-label="Yes" /> : <Minus size={14} className="mx-auto text-slate-300" aria-label="No" />}</td>)}</tr>)}
                </tbody>
              ))}
            </table>
          </div>
        </Card>
      </>}</Ready>
    </Frame>
  )
}

export function Sessions() {
  const { can } = useMe()
  return (
    <Frame title="Signed-in devices">
      <DataTable url="/security/sessions" columns={[{ label: 'Person', wrap: true, render: (s) => <><span className="text-slate-900">{s.user.name}</span><span className="block text-xs text-slate-500">{s.user.email}</span></> }, { label: 'Device', wrap: true, key: 'device' }, { label: 'Address', key: 'ip' }, { label: 'Last used', render: (s) => dateTime(s.lastSeenAt) }, { label: 'Signed in', render: (s) => dateTime(s.createdAt) }]} actions={can('security.manage') ? (s) => [['Sign out this device', () => run('delete', `/security/sessions/${s.id}`, null, 'Device signed out'), true]] : undefined} />
    </Frame>
  )
}
const loginColumns = [{ label: 'When', render: (e) => dateTime(e.at) }, { label: 'Result', render: (e) => <><Badge tone={e.success ? 'green' : 'red'}>{e.success ? 'Signed in' : 'Failed'}</Badge> {e.newDevice && <Badge tone="amber">New device</Badge>}</> }, { label: 'Detail', wrap: true, key: 'reason' }, { label: 'Device', wrap: true, render: (e) => `${e.device ?? '–'} (${e.ip ?? '–'})` }]
const LoginRows = ({ rows }) => <Rows rows={rows} empty="No logins yet" columns={loginColumns} />
export function Logins() {
  return (
    <Frame title="Login history">
      <DataTable url="/security/logins" search="Search email" filters={[{ name: 'result', label: 'Result', options: [['success', 'Signed in'], ['failed', 'Failed']] }]} extra={(d) => d.failures > 0 && <Note kind="warning">{d.failures} failed login{d.failures > 1 ? 's' : ''} in the last 24 hours.</Note>} columns={[loginColumns[0], { label: 'Email', wrap: true, key: 'email' }, ...loginColumns.slice(1)]} />
    </Frame>
  )
}

const MONEY = ['amount', 'refundAmount', 'monthly', 'quarterly', 'annual', 'setupFee', 'refundLimit']
const text = (k, v) => (v === null || v === undefined || v === '' ? '–' : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : MONEY.includes(k) ? money(v) : Array.isArray(v) ? v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : x)).join(', ') || '–' : typeof v === 'object' ? JSON.stringify(v) : /^\d{4}-\d\d-\d\dT/.test(v) ? date(v) : typeof v === 'number' ? number(v) : String(v))
const label = (k) => { const s = k.replace(/([A-Z])/g, ' $1').toLowerCase(); return s[0].toUpperCase() + s.slice(1) }
function Payload({ data }) {
  const flat = Object.entries(data).flatMap(([k, v]) => (['value', 'changes'].includes(k) && v && typeof v === 'object' ? Object.entries(v) : [[k, v]])).filter(([k]) => !/Id$|^id$|Ids$/.test(k) && !(data.whatChanges && ['rules', 'baseVersion'].includes(k)))
  return flat.length ? <Facts cols="sm:grid-cols-2" items={flat.map(([k, v]) => [label(k), <span key={k} className="block max-h-48 overflow-auto whitespace-pre-line">{text(k, v)}</span>])} /> : null
}
export function Approvals() {
  const { user } = useMe()
  const decide = (a, approve) => act({ title: approve ? 'Approve' : 'Reject', url: `/approvals/${a.id}/decide`, extra: { approve }, submitLabel: approve ? 'Approve' : 'Reject', danger: !approve, done: approve ? 'Approved and done' : 'Rejected', after: showLink, wide: true, text: <div className="space-y-4"><p><b className="text-slate-900">{a.title}</b><br />Asked by {a.requestedBy}: {a.reason}</p><Payload data={a.payload} /></div>, fields: [{ name: 'note', label: approve ? 'Note' : 'Reason', type: 'textarea', required: !approve }] })
  return (
    <Page title="Approvals" about="Sensitive changes wait here until a second person agrees. Nobody can approve their own request.">
      <DataTable url="/approvals" empty="Nothing is waiting" filters={[{ name: 'status', label: 'Status', any: 'waiting', options: ['APPROVED', 'REJECTED', 'CANCELLED', ['ALL', 'All']] }]}
        columns={[{ label: 'Request', wrap: true, render: (a) => <><button type="button" className="link text-left" onClick={() => openView(a.title, <div className="space-y-4"><p>{a.reason}</p><Payload data={a.payload} />{a.decidedBy && <p>{words(a.status)} by {a.decidedBy}, {dateTime(a.decidedAt)}. {a.decisionNote}</p>}</div>)}>{a.title}</button><span className="block text-xs text-slate-500">{a.reason}</span></> }, { label: 'Asked by', render: (a) => a.requestedBy }, { label: 'When', render: (a) => dateTime(a.createdAt) }, { label: 'Status', render: (a) => <Badge value={a.status} /> },
          { label: 'Decision', render: (a) => (a.canDecide ? <span className="flex gap-2"><Button small look="primary" onClick={() => decide(a, true)}>Approve</Button><Button small onClick={() => decide(a, false)}>Reject</Button></span> : a.status === 'PENDING' && a.requestedById === user.id ? <Button small onClick={() => run('post', `/approvals/${a.id}/cancel`, {}, 'Request withdrawn')}>Withdraw</Button> : a.decidedBy ?? 'Waiting') }]} />
    </Page>
  )
}

export function Profile() {
  const { user } = useMe()
  const roleName = useRoles()
  const sessions = useQuery({ queryKey: ['/auth/sessions'] })
  const [round, setRound] = useState(0)
  const change = async ({ current, password, again }) => {
    if (password !== again) throw new Error('The two new passwords are not the same')
    await http.post('/auth/change-password', { current, password })
    toast('Password changed. Your other devices were signed out.')
    setRound(round + 1)
    sessions.refetch()
  }
  return (
    <Page title="My profile">
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Card title="Details" actions={<Button small onClick={() => act({ title: 'Edit my details', method: 'patch', url: `/users/${user.id}`, initial: user, fields: [{ name: 'name', label: 'Name', required: true }, { name: 'phone', label: 'Phone', type: 'tel', required: true }] })}>Edit</Button>}><Facts cols="sm:grid-cols-2" items={[['Name', user.name], ['Email', user.email], ['Phone', user.phone], ['Roles', user.roles.map(roleName).join(', ')], ['Schools', words(user.scope)]]} /></Card>
        <Card title="Change password"><PageForm key={round} submitLabel="Change password" submit={change} fields={[{ name: 'current', label: 'Current password', type: 'password', required: true, autoComplete: 'current-password' }, { name: 'password', label: 'New password', type: 'password', required: true, autoComplete: 'new-password' }, { name: 'again', label: 'Repeat new password', type: 'password', required: true, autoComplete: 'new-password' }]} /></Card>
      </div>
      <Card title="My signed-in devices" pad={false}><Ready query={sessions}>{(rows) => (rows.length ? <Rows rows={rows} columns={[{ label: 'Device', wrap: true, render: (s) => <>{s.device} {s.current && <Badge tone="blue">This device</Badge>}</> }, { label: 'Address', key: 'ip' }, { label: 'Last used', render: (s) => dateTime(s.lastSeenAt) }]} actions={(s) => (s.current ? [] : [['Sign out', () => run('delete', `/auth/sessions/${s.id}`, null, 'Device signed out'), true]])} /> : <Empty />)}</Ready></Card>
    </Page>
  )
}
