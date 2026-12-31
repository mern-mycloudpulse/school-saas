import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Paperclip, Plus } from 'lucide-react'
import { act, announce, getFile, http, REASON, run, uploadFile } from '../lib/api.js'
import { openView, toast } from '../lib/overlay.js'
import { useMe } from '../lib/me.js'
import { date, dateTime, until, words } from '../lib/format.js'
import { Badge, Button, Card, Empty, Facts, Menu, Note, Page, Ready, Tabs } from '../ui/kit.jsx'
import DataTable, { Rows } from '../ui/DataTable.jsx'

const Frame = ({ children, ...rest }) => <Page {...rest}><Tabs items={[['Tickets', '/support', true], ['Incidents', '/support/incidents'], ['Help articles', '/support/articles'], ['Saved replies', '/support/replies']]} />{children}</Page>
const PRIORITIES = ['P1', 'P2', 'P3', 'P4']
const useOptions = () => useQuery({ queryKey: ['/tickets/options'] }).data ?? { categories: [], canned: [] }
const people = { url: '/users/names', map: (l) => l.map((u) => ({ value: u.id, label: u.name })) }

/** Time left for the next target. Paused while we wait for the school. */
function Clock({ t }) {
  if (['RESOLVED', 'CLOSED'].includes(t.status)) return t.breached ? <Badge tone="red">Was late</Badge> : <span className="text-slate-500">In time</span>
  if (t.pausedAt) return <span className="text-slate-500">Paused</span>
  const at = t.respondedAt ? t.resolveBy : t.respondBy
  const late = new Date(at) < new Date()
  return <span className={late ? 'font-medium text-red-700' : ''}>{t.respondedAt ? 'Solve' : 'Reply'}: {until(at)}</span>
}

export function Tickets() {
  const { can } = useMe()
  const navigate = useNavigate()
  const { categories } = useOptions()
  const { data: team = [] } = useQuery({ queryKey: ['/users/names'] })
  const create = () => act({ title: 'New ticket', wide: true, url: '/tickets', submitLabel: 'Create ticket', done: 'Ticket created', after: (d) => navigate(`/support/${d.id}`), fields: [
    { name: 'schoolId', label: 'School', type: 'search', required: true, options: { url: '/schools/options', map: (o) => o.schools.map((s) => ({ value: s.id, label: `${s.name} (${s.code})` })) } }, { name: 'subject', label: 'Subject', required: true }, { name: 'description', label: 'What happened', type: 'textarea', rows: 5, required: true },
    { name: 'category', label: 'Category', type: 'select', required: true, half: true, options: categories }, { name: 'priority', label: 'Priority', type: 'select', required: true, half: true, value: 'P3', options: PRIORITIES }, { name: 'source', label: 'Came in by', type: 'select', required: true, half: true, value: 'AGENT', options: [{ value: 'AGENT', label: 'Phone or in person' }, { value: 'EMAIL', label: 'Email' }] }] })
  return (
    <Frame title="Support" actions={can('support.handle') && <Button look="primary" icon={Plus} onClick={create}>New ticket</Button>}>
      <DataTable url="/tickets" search="Search number, subject, school" exportable link={(t) => `/support/${t.id}`} empty="No tickets yet"
        filters={[{ name: 'status', label: 'Status', options: [['open', 'All open'], 'NEW', 'OPEN', 'IN_PROGRESS', 'WAITING', 'ESCALATED', 'REOPENED', 'RESOLVED', 'CLOSED'] }, { name: 'priority', label: 'Priority', options: PRIORITIES }, { name: 'category', label: 'Category', options: categories }, { name: 'assignee', label: 'Assigned', any: 'anyone', options: [['me', 'Me'], ['none', 'Nobody'], ...team.map((u) => [u.id, u.name])] }, { name: 'sla', label: 'Target time', any: 'any', options: [['breached', 'Late']] }]}
        columns={[{ label: 'Ticket', sort: 'number', wrap: true, render: (t) => <><span className="font-medium text-slate-900">{t.subject}</span><span className="block text-xs text-slate-500">{t.number}, {t.school.name}</span></> }, { label: 'Priority', sort: 'priority', render: (t) => <Badge value={t.priority} /> }, { label: 'Status', sort: 'status', render: (t) => <Badge value={t.status} /> }, { label: 'Target', sort: 'resolveBy', render: (t) => <Clock t={t} /> }, { label: 'Category', key: 'category' }, { label: 'Assigned to', render: (t) => t.assignee?.name ?? 'Nobody' }, { label: 'Created', sort: 'createdAt', render: (t) => dateTime(t.createdAt) }]} />
    </Frame>
  )
}

const KINDS = { REPLY: 'Reply to school', INTERNAL: 'Internal note', SCHOOL: 'What the school said' }
function Composer({ t }) {
  const { canned } = useOptions()
  const [kind, setKind] = useState('REPLY')
  const [body, setBody] = useState('')
  const [wait, setWait] = useState(false)
  const [file, setFile] = useState(null)
  const [busy, setBusy] = useState(false)
  const send = async (e) => {
    e.preventDefault()
    setBusy(true)
    try {
      const { data } = await http.post(`/tickets/${t.id}/messages`, { kind, body, wait: kind === 'REPLY' && wait })
      // The message is sent by now, so a bad file is reported on its own.
      const problem = file && (await uploadFile(`/tickets/${t.id}/messages/${data.id}/file`, file).then(() => null, (x) => x.message))
      setBody(''); setFile(null); setWait(false)
      e.target.reset()
      announce(data, kind === 'REPLY' ? 'Reply sent' : 'Saved')
      if (problem) toast(`The file was not added: ${problem}`, 'error')
    } catch (x) { if (!x.silent) toast(x.message, 'error') }
    setBusy(false)
  }
  return (
    <form onSubmit={send} className="space-y-3 border-t border-slate-100 p-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Message type">{Object.entries(KINDS).map(([k, l]) => <Button key={k} small look={kind === k ? 'primary' : 'plain'} aria-pressed={kind === k} onClick={() => setKind(k)}>{l}</Button>)}
        {kind === 'REPLY' && canned.length > 0 && <select aria-label="Use a saved reply" className="input ml-auto w-auto py-1 text-xs" value="" onChange={(e) => setBody(canned.find((c) => c.id === e.target.value)?.body ?? body)}><option value="">Saved replies</option>{canned.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select>}</div>
      <textarea className={`input ${kind === 'INTERNAL' ? 'bg-amber-50' : ''}`} rows={4} required aria-label={KINDS[kind]} placeholder={kind === 'REPLY' ? 'The school gets this by email' : kind === 'INTERNAL' ? 'Only our team sees this' : 'Write what the school told you by phone or email'} value={body} onChange={(e) => setBody(e.target.value)} />
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <input type="file" accept=".pdf,.png,.jpg,.jpeg" aria-label="Attach a file" className="max-w-56 text-xs" onChange={(e) => setFile(e.target.files[0])} />
        {kind === 'REPLY' && <label className="flex items-center gap-2"><input type="checkbox" className="accent-(--brand)" checked={wait} onChange={(e) => setWait(e.target.checked)} />Wait for the school&apos;s answer</label>}
        <Button type="submit" look="primary" busy={busy} className="ml-auto">{kind === 'REPLY' ? 'Send reply' : 'Save'}</Button>
      </div>
    </form>
  )
}

export function TicketDetail() {
  const { id } = useParams()
  const { can } = useMe()
  const navigate = useNavigate()
  const query = useQuery({ queryKey: [`/tickets/${id}`] })
  return (
    <Ready query={query}>{(t) => {
      const post = (path, form) => act({ url: `/tickets/${id}/${path}`, ...form })
      const status = (s, form) => post('status', { extra: { status: s }, done: 'Ticket updated', ...form })
      const done = ['RESOLVED', 'CLOSED'].includes(t.status)
      const handle = can('support.handle')
      const lead = can('support.lead')
      return (
        <Page crumbs={[['Support', '/support']]} title={<>{t.subject} <Badge value={t.status} /><Badge value={t.priority} /></>} about={`${t.number}, created ${dateTime(t.createdAt)}`} actions={handle && <>
          {['NEW', 'OPEN'].includes(t.status) && <Button onClick={() => run('post', `/tickets/${id}/status`, { status: 'IN_PROGRESS' }, 'Ticket in progress')}>Start work</Button>}
          {!done && <Button look="primary" onClick={() => status('RESOLVED', { title: 'Resolve ticket', submitLabel: 'Resolve', fields: [{ name: 'note', label: 'How was it solved?', type: 'textarea', required: true, hint: 'The school gets this by email' }] })}>Resolve</Button>}
          {done && !t.mergedIntoId && <Button onClick={() => status('REOPENED', { title: 'Reopen ticket', submitLabel: 'Reopen', fields: [{ name: 'note', label: 'Why?', type: 'textarea' }] })}>Reopen</Button>}
          <Menu items={[
            t.status === 'RESOLVED' && ['Close', () => status('CLOSED', { title: 'Close ticket', submitLabel: 'Close', fields: [{ name: 'note', label: 'Note', type: 'textarea' }] })], lead && !done && ['Assign', () => post('assign', { title: 'Assign ticket', initial: { userId: t.assigneeId }, done: 'Ticket assigned', fields: [{ name: 'userId', label: 'Team member', type: 'select', required: true, options: people }] })],
            !done && ['Change priority', () => post('priority', { title: 'Change priority', initial: { priority: t.priority }, done: 'Priority changed', fields: [{ name: 'priority', label: 'Priority', type: 'select', required: true, options: PRIORITIES }, REASON] })], !done && t.level < 3 && ['Escalate', () => post('escalate', { title: `Escalate to the ${t.level === 1 ? 'support lead' : 'Platform Owner'}`, submitLabel: 'Escalate', done: 'Ticket escalated', fields: [REASON] })],
            lead && !done && ['Merge into another ticket', () => post('merge', { title: 'Merge duplicate', submitLabel: 'Merge', done: 'Tickets merged', after: (d) => navigate(`/support/${d.id}`), text: 'This ticket closes and continues in the other one.', fields: [{ name: 'number', label: 'Other ticket number', required: true, placeholder: 'T-1001' }] })],
            lead && ['Move to another school', () => post('school', { title: 'Move to another school', done: 'Ticket moved', fields: [{ name: 'schoolId', label: 'School', type: 'search', required: true, options: { url: '/schools/options', map: (o) => o.schools.map((s) => ({ value: s.id, label: s.name })) } }, REASON] })],
            can('impersonation.start') && ['Ask for a support view', () => act({ title: `View ${t.school.name} as its admin`, url: `/schools/${t.school.id}/impersonate`, extra: { ticketId: t.id }, submitLabel: 'Ask for approval', fields: [REASON] })], done && ['Record rating', () => post('rating', { title: 'Rating from the school', done: 'Rating saved', fields: [{ name: 'rating', label: 'Rating (1 to 5)', type: 'number', min: 1, max: 5, required: true }, { name: 'comment', label: 'Comment' }] })]]} />
        </>}>
          {t.mergedIntoId && <Note>This ticket was merged. <Link className="link" to={`/support/${t.mergedIntoId}`}>Open the other ticket</Link></Note>}
          <div className="grid items-start gap-4 lg:grid-cols-3">
            <Card title="Conversation" pad={false} className="lg:col-span-2">
              <ol className="space-y-4 p-4 text-sm">
                <li className="rounded-lg bg-slate-50 p-3"><p className="mb-1 text-xs text-slate-500">{t.school.name}, {dateTime(t.createdAt)}</p><p className="whitespace-pre-line text-slate-900">{t.description}</p></li>
                {t.messages.map((m) => m.kind === 'SYSTEM' ? <li key={m.id} className="text-xs whitespace-pre-line text-slate-500">{m.body} ({m.author}, {dateTime(m.createdAt)})</li> : (
                  <li key={m.id} className={`rounded-lg p-3 ${m.kind === 'INTERNAL' ? 'bg-amber-50' : m.fromSchool ? 'bg-slate-50' : 'bg-blue-50'}`}>
                    <p className="mb-1 text-xs text-slate-500">{m.author}, {dateTime(m.createdAt)}{m.kind === 'INTERNAL' && ' (internal note)'}</p><p className="whitespace-pre-line text-slate-900">{m.body}</p>
                    {m.hasFile && <button type="button" className="link mt-2 inline-flex items-center gap-1" onClick={() => getFile(`/tickets/${id}/messages/${m.id}/file`, { open: true })}><Paperclip size={14} aria-hidden />{m.fileName}</button>}
                  </li>
                ))}
              </ol>
              {handle && t.status !== 'CLOSED' && <Composer t={t} />}
            </Card>
            <Card title="Details"><Facts cols="grid-cols-2 lg:grid-cols-1" items={[['School', <Link key="s" className="link" to={`/schools/${t.school.id}`}>{t.school.name}</Link>], ['Target', <Clock key="c" t={t} />], ['Assigned to', t.assignee?.name ?? 'Nobody'], ['Category', t.category], ['First reply due', dateTime(t.respondBy)], ['Solve by', dateTime(t.resolveBy)], ['Level', ['', 'Agent', 'Support lead', 'Platform Owner'][t.level]], t.incident && ['Incident', t.incident.title], t.resolutionNote && ['Solution', t.resolutionNote], t.rating && ['Rating', `${t.rating} of 5. ${t.ratingComment ?? ''}`], t.merged.length > 0 && ['Merged tickets', t.merged.map((m) => m.number).join(', ')], t.views.length > 0 && ['Support views', t.views.map((v) => `${v.userName} (${words(v.status)})`).join(', ')]]} /></Card>
          </div>
        </Page>
      )
    }}</Ready>
  )
}

export function Incidents() {
  const { can } = useMe()
  const query = useQuery({ queryKey: ['/incidents'] })
  const edit = can('support.lead', 'notifications.incident')
  return (
    <Frame title="Incidents" about="One place for an outage that affects many schools." actions={edit && <Button look="primary" icon={Plus} onClick={() => act({ title: 'New incident', url: '/incidents', done: 'Incident opened', fields: [{ name: 'title', label: 'Title', required: true }, { name: 'impact', label: 'Who is affected and how', type: 'textarea', required: true }] })}>New incident</Button>}>
      <Ready query={query}>{(rows) => (rows.length ? rows.map((i) => (
        <Card key={i.id} title={<span className="flex flex-wrap items-center gap-2">{i.title}<Badge value={i.status} /></span>} actions={<>
          {can('support.lead') && <Button small onClick={() => act({ title: 'Link a ticket', url: `/incidents/${i.id}/tickets`, done: 'Ticket linked', fields: [{ name: 'number', label: 'Ticket number', required: true, placeholder: 'T-1001' }] })}>Link ticket</Button>}
          {edit && <Button small onClick={() => act({ title: 'Update incident', url: `/incidents/${i.id}/update`, initial: { status: i.status, cause: i.cause }, done: 'Incident updated', fields: [{ name: 'body', label: 'What is new', type: 'textarea', required: true }, { name: 'status', label: 'Status', type: 'select', required: true, options: ['OPEN', 'MONITORING', 'CLOSED'] }, { name: 'cause', label: 'Cause summary', type: 'textarea', hint: 'Needed before closing' }] })}>Update</Button>}</>}>
          <p className="mb-3 text-sm text-slate-500">Opened {dateTime(i.createdAt)} by {i.createdBy}. {i._count.tickets} linked tickets.</p>
          <ol className="space-y-2 border-l-2 border-slate-200 pl-4 text-sm">{i.updates.map((u, k) => <li key={k}><p className="whitespace-pre-line text-slate-900">{u.body}</p><p className="text-xs text-slate-500">{u.by}, {dateTime(u.at)}{u.status && `, ${words(u.status)}`}</p></li>)}</ol>
          {i.cause && <p className="mt-3 text-sm"><b>Cause:</b> {i.cause}</p>}
        </Card>
      )) : <Card><Empty>No incidents</Empty></Card>)}</Ready>
    </Frame>
  )
}

export function Articles() {
  const { can } = useMe()
  const { categories } = useOptions()
  const query = useQuery({ queryKey: ['/articles'] })
  const form = (a) => act({ title: a ? 'Edit article' : 'New article', wide: true, method: a ? 'put' : 'post', url: a ? `/articles/${a.id}` : '/articles', initial: a, done: 'Article saved', fields: [{ name: 'title', label: 'Title', required: true }, { name: 'category', label: 'Category', type: 'select', required: true, half: true, options: categories }, { name: 'status', label: 'Status', type: 'select', required: true, half: true, value: 'DRAFT', options: ['DRAFT', 'PUBLISHED'] }, { name: 'body', label: 'Text', type: 'textarea', rows: 12, required: true }] })
  return (
    <Frame title="Help articles" about="Published articles will show in the school panel." actions={can('support.lead') && <Button look="primary" icon={Plus} onClick={() => form()}>New article</Button>}>
      <Card pad={false}><Ready query={query}>{(rows) => <Rows rows={rows} empty="No articles yet" columns={[{ label: 'Title', wrap: true, render: (a) => <button type="button" className="link text-left" onClick={() => openView(a.title, <p className="whitespace-pre-line">{a.body}</p>, true)}>{a.title}</button> }, { label: 'Category', key: 'category' }, { label: 'Status', render: (a) => <Badge value={a.status} /> }, { label: 'Changed', render: (a) => `${date(a.updatedAt)}, ${a.updatedBy}` }]} actions={can('support.lead') ? (a) => [['Edit', () => form(a)]] : undefined} />}</Ready></Card>
    </Frame>
  )
}
export function SavedReplies() {
  const { can } = useMe()
  const query = useQuery({ queryKey: ['/tickets/options'] })
  return (
    <Frame title="Saved replies" about="Ready answers for common questions." actions={can('support.lead') && <Button look="primary" icon={Plus} onClick={() => act({ title: 'New saved reply', url: '/canned', done: 'Reply saved', fields: [{ name: 'title', label: 'Title', required: true }, { name: 'body', label: 'Text', type: 'textarea', rows: 6, required: true }] })}>New reply</Button>}>
      <Card pad={false}><Ready query={query}>{({ canned }) => <Rows rows={canned} empty="No saved replies yet" columns={[{ label: 'Title', key: 'title' }, { label: 'Text', wrap: true, key: 'body' }]} actions={can('support.lead') ? (c) => [['Delete', () => act({ title: `Delete "${c.title}"`, method: 'delete', url: `/canned/${c.id}`, submitLabel: 'Delete', danger: true, done: 'Reply deleted', text: 'It is removed for good.' }), true]] : undefined} />}</Ready></Card>
    </Frame>
  )
}
