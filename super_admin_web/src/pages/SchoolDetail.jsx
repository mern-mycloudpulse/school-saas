import { useState } from 'react'
import { useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Check, Download, FileText, Plus, X } from 'lucide-react'
import { act, announce, getFile, REASON, run, uploadFile } from '../lib/api.js'
import { openForm, openView } from '../lib/overlay.js'
import { planActions } from '../lib/planForms.js'
import { schoolSections } from '../lib/schoolForm.js'
import { actionName, date, dateTime, money, number, words } from '../lib/format.js'
import { useMe } from '../lib/me.js'
import { Badge, Button, Card, CopyLink, Empty, Facts, Menu, Note, Page, Ready, Tabs } from '../ui/kit.jsx'
import DataTable, { Rows } from '../ui/DataTable.jsx'
import { ModuleAccess } from './Modules.jsx'

const DOCS = ['Registration certificate', 'Affiliation certificate', 'Signatory ID', 'Tax certificate', 'Other']
const showLink = (out) => out?.link && openView('Set-password link', <div className="space-y-3"><p>Email is not working, so share this link yourself. It works once.</p><CopyLink value={out.link} /></div>)
const sendInvite = async (s, u) => showLink(await run('post', `/schools/${s.id}/admins/${u.id}/invite`, {}, 'Set-password link ready'))

function statusActions(s, can) {
  const post = (path, form) => act({ url: `/schools/${s.id}/${path}`, ...form })
  const live = ['TRIAL', 'ACTIVE', 'GRACE'].includes(s.status)
  return [
    can('impersonation.start') && ['Ask for a support view', () => post('impersonate', { title: `View ${s.name} as its admin`, submitLabel: 'Ask for approval', text: 'It is read-only and time-limited. Another person must approve it, and the school is told.', fields: [REASON] })],
    !s.verifiedAt && !s.goLiveException && can('schools.verify') && ['Ask to go live before verification', () => post('exception', { title: 'Go live before verification', submitLabel: 'Ask the Owner', fields: [REASON] })],
    live && can('schools.request_suspend', 'schools.manage') && ['Suspend', () => post('suspend', { title: `Suspend ${s.name}`, danger: true, submitLabel: 'Suspend', done: 'School suspended', text: 'The School Admin can still read, export and pay. Everyone else loses access.', fields: [{ name: 'category', label: 'Type', type: 'select', required: true, options: ['Non-payment', 'Policy violation', 'Security issue', 'School request'] }, REASON] }), true],
    s.status === 'SUSPENDED' && can('schools.manage') && ['Reactivate', () => post('reactivate', { title: `Reactivate ${s.name}`, submitLabel: 'Reactivate', done: 'School is active again', fields: [REASON] })],
    can('schools.manage') && ['Download school data', () => getFile(`/schools/${s.id}/export`)],
    can('schools.manage') && ['Change subdomain', () => post('subdomain', { title: 'Change subdomain', initial: { subdomain: s.subdomain }, done: 'Subdomain changed', fields: [{ name: 'subdomain', label: 'Subdomain', required: true, hint: 'The old address stops working and is never given to another school' }, REASON] })],
    can('schools.manage') && !['CANCELLED', 'ARCHIVED', 'DELETED'].includes(s.status) && ['Close school now', () => post('cancel', { title: `Close ${s.name}`, danger: true, submitLabel: 'Close school', done: 'School closed', text: 'Access ends now. The School Admin can export data for a limited time. To end at the cycle end instead, cancel the subscription.', fields: [REASON] }), true],
    s.status === 'ARCHIVED' && can('schools.delete') && ['Ask to delete permanently', () => post('delete', { title: `Permanently delete ${s.name}`, danger: true, submitLabel: 'Ask the Owner', text: 'This removes the data of the school for good. It cannot be undone. Invoices are kept by law.', fields: [REASON, { name: 'waiver', type: 'checkbox', label: 'The school gave a written waiver of its data export', hint: s.exportedAt ? `Data was exported on ${date(s.exportedAt)}` : 'Needed because no export was made' }] }), true],
  ]
}

function Overview({ s, can }) {
  const { data: options } = useQuery({ queryKey: ['/schools/options'] })
  const edit = () => act({ title: 'Edit school', wide: true, method: 'patch', url: `/schools/${s.id}`, initial: s, fields: [
    ...schoolSections(options).flatMap((x) => x.fields), { name: 'customDomain', label: 'Custom domain', half: true }, { name: 'isTest', type: 'checkbox', label: 'This is a test school' },
    { name: 'reason', label: 'Reason', type: 'textarea', hint: s.verifiedAt ? 'Needed to change the name, GST number or email. Those need approval.' : undefined }] })
  const step = (o) => !['documents', 'plan', 'admin'].includes(o.key) && can('schools.onboard')
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div className="space-y-4 lg:col-span-2">
        <Card title="School details" actions={can('schools.edit') && options && <Button small onClick={edit}>Edit</Button>}>
          <Facts items={[['Type', s.type], ['Board', s.board], ['Registration number', s.registrationNumber], ['Phone', s.phone], ['Email', s.email], ['Website', s.website], ['Address', `${s.address}, ${s.city}, ${s.state} ${s.pincode ?? ''}`], ['Subdomain', s.subdomain], ['Custom domain', s.customDomain], ['Students (about)', number(s.approxStudents)], ['Staff (about)', number(s.approxStaff)], ['Plan asked for', s.planInterest], ['Billing name', s.billingName ?? s.name], ['GST number', s.taxNumber], ['Consent', `${s.consentBy ?? '–'}, ${date(s.consentAt)}`], ['Added', `${date(s.createdAt)}, ${s.source === 'SELF' ? 'by the school' : 'by our team'}`], s.previousNames.length > 0 && ['Earlier names', s.previousNames.join(', ')]]} />
        </Card>
        <Card title="Usage"><Facts cols="grid-cols-2 sm:grid-cols-4" items={[
          ['Students', `${number(s.usage?.students ?? 0)} of ${number(s.access.limits.students)}`], ['Staff', `${number((s.usage?.staff ?? 0) + (s.usage?.teachers ?? 0))} of ${number(s.access.limits.staff)}`], ['Storage', `${number((s.usage?.storageMb ?? 0) / 1024)} of ${s.access.limits.storageGb} GB`], ['SMS this month', `${number(s.usage?.smsUsed ?? 0)} of ${number(s.access.limits.smsCredits)}`]]} /></Card>
        <Card title="Branches" pad={false} actions={can('schools.edit') && <Button small icon={Plus} onClick={() => act({ title: 'Add branch', url: `/schools/${s.id}/branches`, done: 'Branch added', fields: [{ name: 'name', label: 'Name', required: true }, { name: 'city', label: 'City', required: true }] })}>Add</Button>}>
          <Rows rows={s.branches} columns={[{ label: 'Name', render: (b) => <>{b.name} {b.isMain && <Badge>Main</Badge>}</> }, { label: 'City', key: 'city' }, { label: 'Added', render: (b) => date(b.createdAt) }]} />
        </Card>
      </div>
      <div className="space-y-4">
        <Card title="Onboarding">
          <ul className="space-y-2.5 text-sm">{s.onboarding.map((o) => (
            <li key={o.key}><label className="flex items-start gap-2.5"><input type="checkbox" className="mt-0.5 size-4 accent-(--brand)" checked={Boolean(o.doneAt)} disabled={!step(o)} onChange={(e) => run('post', `/schools/${s.id}/onboarding/${o.key}`, { done: e.target.checked }, 'Checklist updated')} /><span className={o.doneAt ? 'text-slate-500' : 'text-slate-900'}>{o.label}{o.doneAt && <span className="block text-xs">{o.doneBy}, {date(o.doneAt)}</span>}</span></label></li>
          ))}</ul>
          <p className="mt-3 text-xs text-slate-500">The first three steps complete by themselves.</p>
        </Card>
        <Card title="Our team" actions={can('schools.assign') && <Button small onClick={() => act({ title: 'Assign team members', method: 'put', url: `/schools/${s.id}/assignments`, initial: { userIds: s.assignments.map((a) => a.userId) }, fields: [{ name: 'userIds', label: 'Team members', type: 'many', options: { url: '/users/names', map: (l) => l.map((u) => ({ value: u.id, label: u.name })) } }] })}>Change</Button>}>
          {s.assignments.length ? <ul className="space-y-1 text-sm">{s.assignments.map((a) => <li key={a.id}>{a.user.name}{a.until && ` until ${date(a.until)}`}</li>)}</ul> : <p className="text-sm text-slate-500">Nobody is assigned.</p>}
        </Card>
        <Card title="Tags" actions={can('schools.note') && <Button small onClick={() => act({ title: 'Tags', method: 'put', url: `/schools/${s.id}/tags`, initial: { tags: s.tags.join(', ') }, map: (v) => ({ tags: (v.tags ?? '').split(',').map((t) => t.trim()).filter(Boolean) }), fields: [{ name: 'tags', label: 'Tags', hint: 'Separate with commas' }] })}>Change</Button>}>
          {s.tags.length ? <div className="flex flex-wrap gap-1.5">{s.tags.map((t) => <Badge key={t}>{t}</Badge>)}</div> : <p className="text-sm text-slate-500">No tags.</p>}
        </Card>
      </div>
    </div>
  )
}

function Documents({ s, can }) {
  const upload = () => openForm({ title: 'Upload document', submitLabel: 'Upload', fields: [{ name: 'type', label: 'Type', type: 'select', options: DOCS, required: true }, { name: 'file', label: 'File', type: 'file', required: true, hint: 'PDF, PNG or JPG' }], submit: async (v) => announce((await uploadFile(`/schools/${s.id}/documents`, v.file, { type: v.type })).data, 'Document uploaded') })
  const verify = (approve) => act({ title: approve ? 'Verify school' : 'Ask for corrections', url: `/schools/${s.id}/verify`, extra: { approve }, submitLabel: approve ? 'Verify' : 'Send', done: approve ? 'School verified' : 'The school was asked for corrections', fields: [{ name: 'reason', label: approve ? 'Note' : 'What must the school correct?', type: 'textarea', required: !approve }] })
  return (
    <div className="space-y-4">
      {!s.verifiedAt && can('schools.verify') && <Note>To verify this school, approve a registration or affiliation certificate and the signatory&apos;s ID.<div className="mt-3 flex flex-wrap gap-2"><Button small look="primary" icon={Check} onClick={() => verify(true)}>Verify school</Button><Button small icon={X} onClick={() => verify(false)}>Ask for corrections</Button></div></Note>}
      <Card title="Documents" pad={false} actions={can('schools.verify', 'schools.edit') && <Button small icon={Plus} onClick={upload}>Upload</Button>}>
        <Rows rows={s.documents} empty="No documents yet" columns={[
          { label: 'Type', key: 'type' }, { label: 'File', wrap: true, render: (d) => (can('schools.verify') ? <button type="button" className="link text-left" onClick={() => getFile(`/schools/${s.id}/documents/${d.id}`, { open: true })}>{d.fileName}</button> : d.fileName) },
          { label: 'Status', wrap: true, render: (d) => <><Badge value={d.status} />{d.reason && <span className="block text-xs text-slate-500">{d.reason}</span>}</> }, { label: 'Uploaded', render: (d) => date(d.createdAt) }, { label: 'Checked by', render: (d) => d.reviewedBy ?? '–' }]}
          actions={can('schools.verify') ? (d) => d.status === 'PENDING' ? [['Approve', () => run('post', `/schools/${s.id}/documents/${d.id}`, { approve: true }, 'Document approved')], ['Reject', () => act({ title: 'Reject document', url: `/schools/${s.id}/documents/${d.id}`, extra: { approve: false }, submitLabel: 'Reject', danger: true, done: 'Document rejected', fields: [REASON] }), true]] : [] : undefined} />
      </Card>
    </div>
  )
}

function Admins({ s, can }) {
  const add = () => act({ title: 'Add School Admin', url: `/schools/${s.id}/admins`, submitLabel: 'Add and send link', done: 'School Admin added', after: showLink, fields: [{ name: 'name', label: 'Full name', required: true }, { name: 'email', label: 'Email', type: 'email', required: true }, { name: 'phone', label: 'Phone', type: 'tel', required: true }, { name: 'designation', label: 'Designation' }] })
  const path = (u, x) => `/schools/${s.id}/admins/${u.id}/${x}`
  return (
    <Card title="School Admins" pad={false} actions={can('schools.edit') && <Button small icon={Plus} onClick={add}>Add School Admin</Button>}>
      <Rows rows={s.users} columns={[
        { label: 'Name', wrap: true, render: (u) => <><span className="font-medium text-slate-900">{u.name}</span> {u.isOwner && <Badge tone="blue">Owner</Badge>}<span className="block text-xs text-slate-500">{u.designation}</span></> },
        { label: 'Email', key: 'email', wrap: true }, { label: 'Phone', key: 'phone' }, { label: 'Status', render: (u) => <Badge value={u.status} /> }, { label: 'Last sign-in', render: (u) => dateTime(u.lastLoginAt) }]}
        actions={can('schools.edit') ? (u) => u.status === 'DEACTIVATED' ? [] : [
          [u.status === 'INVITED' ? 'Send login link' : 'Send password reset link', () => sendInvite(s, u)],
          !u.isOwner && can('schools.manage') && ['Make owner', () => act({ title: `Make ${u.name} the owner`, url: path(u, 'owner'), done: 'Owner changed', fields: [REASON] })],
          !u.isOwner && ['Deactivate', () => act({ title: `Deactivate ${u.name}`, url: path(u, 'deactivate'), danger: true, submitLabel: 'Deactivate', done: 'Account deactivated', fields: [REASON] }), true],
        ] : undefined} />
      <p className="border-t border-slate-100 px-4 py-3 text-xs text-slate-500">School Admins set their own password from a one-time link. Nobody here ever sees it.</p>
    </Card>
  )
}

function Plan({ s, can }) {
  const history = useQuery({ queryKey: [`/subscriptions/${s.id}/history`], enabled: can('subscriptions.view') })
  const sub = s.subscription
  const running = sub && !['PENDING', 'CANCELLED', 'EXPIRED'].includes(sub.status)
  const paid = running && sub.status !== 'TRIAL'
  const set = can('subscriptions.assign')
  const manage = can('subscriptions.manage')
  const v = sub?.planVersion
  return (
    <div className="space-y-4">
      {sub?.status === 'PENDING' && <Note>The plan starts when the first invoice is paid.</Note>}
      {sub?.cancelAt && <Note kind="warning">This subscription ends on {date(sub.cancelAt)}.</Note>}
      {sub?.nextPlanId && <Note>The plan changes on {date(sub.nextAt)}.</Note>}
      <Card title="Subscription" actions={<>
        {set && !sub?.trialUsed && !running && s.status === 'VERIFIED' && <Button small onClick={() => planActions.trial(s)}>Start trial</Button>}
        {set && sub?.status === 'TRIAL' && <Button small onClick={() => planActions.extend(s)}>Extend trial</Button>}
        {set && !paid && <Button small look="primary" onClick={() => planActions.assign(s)}>Assign paid plan</Button>}
        {manage && paid && <Button small look="primary" onClick={() => planActions.upgrade(s)}>Upgrade</Button>}
        {manage && running && <Menu items={[
          paid && ['Sell an add-on', () => planActions.addon(s)], paid && ['Change plan at cycle end', () => planActions.downgrade(s)],
          paid && !sub.cancelAt && [sub.autoRenew ? 'Stop auto-renewal' : 'Turn on auto-renewal', () => run('post', `/subscriptions/${s.id}/auto-renew`, { autoRenew: !sub.autoRenew }, 'Auto-renewal changed')],
          (sub.cancelAt || sub.nextPlanId) && ['Keep the current plan', () => run('post', `/subscriptions/${s.id}/keep`, {}, 'The current plan continues')],
          !sub.cancelAt && ['Cancel subscription', () => planActions.cancel(s), true]]} />}
      </>}>
        {!sub ? <Empty>No plan yet. {s.verifiedAt || s.goLiveException ? 'Start a trial or assign a paid plan.' : 'Verify the school first.'}</Empty> : <Facts items={[
          ['Plan', `${v.plan.name} (version ${v.version})`], ['Status', <Badge key="s" value={sub.status} />], ['Billing', words(sub.cycle)], sub.status === 'TRIAL' ? ['Trial ends', date(sub.trialEndsAt)] : ['Current period', sub.periodEnd ? `${date(sub.periodStart)} to ${date(sub.periodEnd)}` : '–'], ['Auto-renewal', sub.autoRenew ? 'On' : 'Off'],
          s.mrr !== undefined && ['Monthly value (MRR)', money(s.mrr)], sub.discountPercent > 0 && ['Discount', `${sub.discountPercent}%`], ['Add-ons', sub.addOns.filter((a) => a.status === 'ACTIVE').map((a) => `${a.addOn.name}${a.quantity > 1 ? ` × ${a.quantity}` : ''}`).join(', ') || 'None']]} />}
      </Card>
      {can('subscriptions.view') && <Card title="History" pad={false}><Ready query={history}>{(rows) => <Rows rows={rows} columns={[{ label: 'When', render: (e) => dateTime(e.effectiveAt) }, { label: 'Change', render: (e) => words(e.type) }, { label: 'Detail', wrap: true, key: 'detail' }, rows[0]?.mrrAfter !== undefined && { label: 'MRR', right: true, render: (e) => money(e.mrrAfter) }, { label: 'By', key: 'by' }, { label: 'Reason', wrap: true, render: (e) => e.reason ?? '–' }]} />}</Ready></Card>}
    </div>
  )
}

function Statement({ s }) {
  const [range, setRange] = useState({ from: '', to: '' })
  const params = Object.fromEntries(Object.entries(range).filter(([, v]) => v))
  const query = useQuery({ queryKey: [`/ledger/${s.id}`, params] })
  return (
    <Card title="Account statement" pad={false} actions={<>
      {['from', 'to'].map((k) => <label key={k} className="flex items-center gap-1.5 text-xs text-slate-500">{words(k === 'from' ? 'From' : 'To')}<input type="date" className="input w-auto py-1" value={range[k]} onChange={(e) => setRange({ ...range, [k]: e.target.value })} /></label>)}
      <Button small icon={Download} onClick={() => getFile(`/ledger/${s.id}`, { params: { ...params, format: 'csv' } })}>Download</Button></>}>
      <Ready query={query}>{(d) => <>
        <div className="border-b border-slate-100 p-4"><Facts items={[['Opening balance', money(d.opening)], ['Balance to pay', money(d.closing)], ['Credit held for the school', money(d.credit)]]} /></div>
        <Rows rows={d.rows} columns={[{ label: 'Date', render: (e) => date(e.at) }, { label: 'Type', render: (e) => words(e.type) }, { label: 'Reference', key: 'reference' }, { label: 'Description', wrap: true, key: 'description' }, { label: 'Charged', right: true, render: (e) => (e.debit ? money(e.debit) : '') }, { label: 'Received', right: true, render: (e) => (e.credit ? money(e.credit) : '') }, { label: 'Balance', right: true, render: (e) => money(e.balance) }]} />
      </>}</Ready>
    </Card>
  )
}

function Billing({ s, can }) {
  return (
    <div className="space-y-4">
      <DataTable key="i" local url="/invoices" params={{ schoolId: s.id }} link={can('billing.view') ? (i) => `/billing/invoices/${i.id}` : undefined} empty="No invoices yet"
        columns={[{ label: 'Invoice', render: (i) => i.number ?? 'Draft' }, { label: 'Type', render: (i) => words(i.type) }, { label: 'Status', render: (i) => <Badge value={i.status} /> }, { label: 'Due', render: (i) => date(i.dueAt) }, can('billing.view') && { label: 'Total', right: true, render: (i) => money(i.total) }, can('billing.view') && { label: 'Balance', right: true, render: (i) => money(i.balance) }]} />
      {can('billing.view') && <Statement s={s} />}
    </div>
  )
}

function Notes({ s, can }) {
  return (
    <Card title="Internal notes" actions={can('schools.note') && <Button small icon={Plus} onClick={() => act({ title: 'Add note', url: `/schools/${s.id}/notes`, done: 'Note added', fields: [{ name: 'body', label: 'Note', type: 'textarea', required: true, hint: 'Only our team sees this' }] })}>Add note</Button>}>
      {s.notes.length ? <ul className="space-y-4">{s.notes.map((n) => <li key={n.id} className="text-sm"><p className="whitespace-pre-line text-slate-900">{n.body}</p><p className="mt-0.5 text-xs text-slate-500">{n.author}, {dateTime(n.createdAt)}</p></li>)}</ul> : <Empty>No notes yet</Empty>}
    </Card>
  )
}

function History({ s }) {
  const query = useQuery({ queryKey: [`/schools/${s.id}/timeline`] })
  return (
    <div className="space-y-4">
      <Card title="Status changes" pad={false}><Rows rows={s.statusHistory} columns={[{ label: 'When', render: (h) => dateTime(h.createdAt) }, { label: 'Change', render: (h) => <>{h.from && <><Badge value={h.from} /> to </>}<Badge value={h.to} /></> }, { label: 'Reason', wrap: true, key: 'reason' }, { label: 'By', key: 'by' }]} /></Card>
      {s.impersonations.length > 0 && <Card title="Support views" pad={false}><Rows rows={s.impersonations} columns={[{ label: 'Asked', render: (x) => dateTime(x.createdAt) }, { label: 'Who', key: 'userName' }, { label: 'Status', render: (x) => <Badge value={x.status} /> }, { label: 'Reason', wrap: true, key: 'reason' }]} /></Card>}
      {s.acceptances.length > 0 && <Card title="Terms accepted" pad={false}><Rows rows={s.acceptances} columns={[{ label: 'Document', render: (a) => `${a.document.title} (version ${a.document.version})` }, { label: 'By', key: 'person' }, { label: 'When', render: (a) => dateTime(a.at) }]} /></Card>}
      <Card title="Everything that happened" pad={false}><Ready query={query}>{(rows) => <Rows rows={rows} columns={[{ label: 'When', render: (a) => dateTime(a.at) }, { label: 'Who', key: 'userName' }, { label: 'Action', wrap: true, render: (a) => actionName(a.action) }, { label: 'Reason', wrap: true, render: (a) => a.reason ?? '–' }]} />}</Ready></Card>
    </div>
  )
}

const TABS = [['Overview', '', Overview], ['Documents', 'documents', Documents], ['School Admins', 'admins', Admins], ['Plan', 'plan', Plan], ['Modules', 'modules', ({ s }) => <ModuleAccess schoolId={s.id} />, 'modules.view'], ['Billing', 'billing', Billing, 'billing.status'],
  ['Tickets', 'tickets', ({ s }) => <DataTable local url="/tickets" params={{ schoolId: s.id }} link={(t) => `/support/${t.id}`} empty="No tickets" columns={[{ label: 'Ticket', key: 'number' }, { label: 'Subject', wrap: true, key: 'subject' }, { label: 'Priority', render: (t) => <Badge value={t.priority} /> }, { label: 'Status', render: (t) => <Badge value={t.status} /> }, { label: 'Created', render: (t) => date(t.createdAt) }]} />, 'support.view'], ['Notes', 'notes', Notes], ['History', 'history', History]]

export default function SchoolDetail() {
  const { id, tab = '' } = useParams()
  const { can } = useMe()
  const query = useQuery({ queryKey: [`/schools/${id}`] })
  const tabs = TABS.filter(([, , , needs]) => !needs || can(needs))
  const View = (tabs.find((t) => t[1] === tab) ?? tabs[0])[2]
  return (
    <Ready query={query}>{(s) => (
      <Page crumbs={[['Schools', '/schools']]} title={<>{s.name} <Badge value={s.status} />{s.isTest && <Badge>Test</Badge>}{s.flagged && <Badge tone="red">Check</Badge>}</>} about={`${s.code}, ${s.city}, ${s.state}`} actions={<Menu label="School actions" items={statusActions(s, can)} />}>
        {s.status === 'SUSPENDED' && <Note kind="critical">Suspended: {s.statusReason}</Note>}
        {s.status === 'GRACE' && <Note kind="warning">Payment is overdue. Grace ends on {date(s.graceEndsAt)}.</Note>}
        {s.status === 'CANCELLED' && <Note kind="warning">Cancelled. The school can export its data until {date(s.exportUntil)}.</Note>}
        {s.status === 'ARCHIVED' && <Note kind="warning">Archived. The data is kept until {date(s.retentionUntil)}.</Note>}
        {s.pending.map((p) => <Note key={p.id}><FileText size={15} className="mr-1.5 inline" aria-hidden />Waiting for approval: {p.title} (asked by {p.requestedBy})</Note>)}
        <Tabs items={tabs.map(([label, path]) => [label, `/schools/${id}${path && `/${path}`}`, true])} />
        <View s={s} can={can} />
      </Page>
    )}</Ready>
  )
}
