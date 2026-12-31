import { useNavigate, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { act, announce, http, REASON, run } from '../lib/api.js'
import { openForm, toast } from '../lib/overlay.js'
import { useMe } from '../lib/me.js'
import { count as plural, date, dateTime, words } from '../lib/format.js'
import { Badge, Button, Card, Facts, Menu, Note, Page, Ready, Tabs } from '../ui/kit.jsx'
import DataTable, { Rows } from '../ui/DataTable.jsx'

const Frame = ({ children, ...rest }) => <Page {...rest}><Tabs items={[['Announcements', '/notifications', true], ['Delivery log', '/notifications/deliveries'], ['Message templates', '/notifications/templates']]} />{children}</Page>
const TARGET = ['statuses', 'plans', 'states', 'boards', 'schoolIds', 'module', 'ownersOnly']
const names = (map) => (o) => map(o).map((x) => (typeof x === 'string' ? { value: x, label: x } : x))
const fields = (can) => [
  { name: 'kind', label: 'About', type: 'select', required: true, half: true, value: can('notifications.send') ? 'GENERAL' : 'MAINTENANCE', options: [...(can('notifications.send') ? ['GENERAL'] : []), 'MAINTENANCE', 'INCIDENT', ...(can('notifications.send') ? ['CORRECTION'] : [])] },
  { name: 'type', label: 'Importance', type: 'select', required: true, half: true, value: 'SERVICE', options: [{ value: 'CRITICAL', label: 'Critical (sent at any hour)' }, { value: 'SERVICE', label: 'Service' }, { value: 'PROMOTIONAL', label: 'Promotional' }], hint: 'Promotions skip schools that opted out' },
  { name: 'title', label: 'Title', required: true }, { name: 'body', label: 'Message', type: 'textarea', rows: 6, required: true },
  { name: 'channels', label: 'Send by', type: 'checks', required: true, value: ['EMAIL'], options: [{ value: 'EMAIL', label: 'Email' }, { value: 'BANNER', label: 'Banner in the school panel' }], hint: 'SMS, WhatsApp and push need a provider first' },
  { name: 'bannerUntil', label: 'Banner disappears', type: 'datetime', required: true, half: true, show: (v) => v.channels?.includes('BANNER') },
  { name: 'startsAt', label: 'Maintenance starts', type: 'datetime', required: true, half: true, show: (v) => v.kind === 'MAINTENANCE' }, { name: 'minutes', label: 'Lasts (minutes)', type: 'number', min: 1, required: true, half: true, show: (v) => v.kind === 'MAINTENANCE' },
  { name: 'scheduledAt', label: 'Send later', type: 'datetime', half: true, hint: 'Leave empty to send when you press Send' },
  { name: 'statuses', label: 'Only schools with status', type: 'many', options: ['TRIAL', 'ACTIVE', 'GRACE', 'SUSPENDED'], hint: 'Leave all of these empty to reach every live school' },
  { name: 'plans', label: 'Only these plans', type: 'many', options: { url: '/plans', map: (l) => l.map((p) => ({ value: p.key, label: p.name })) } }, { name: 'states', label: 'Only these states', type: 'many', options: { url: '/schools/options', map: names((o) => o.states) } }, { name: 'boards', label: 'Only these boards', type: 'many', options: { url: '/schools/options', map: names((o) => o.boards) } },
  { name: 'module', label: 'Only schools with this module', type: 'select', none: 'Any', options: { url: '/modules', map: (l) => l.map((m) => ({ value: m.key, label: m.name })) } }, { name: 'schoolIds', label: 'Only these schools', type: 'many', options: { url: '/schools/options', map: (o) => o.schools.map((s) => ({ value: s.id, label: s.name })) } },
  { name: 'ownersOnly', type: 'checkbox', label: 'Only the owner of each school' }, { name: 'needsAck', type: 'checkbox', label: 'Ask people to confirm that they read it' },
]
const shape = (v) => ({ ...Object.fromEntries(Object.entries(v).filter(([k]) => !TARGET.includes(k))), target: Object.fromEntries(TARGET.map((k) => [k, v[k]])) })
const form = (can, a, after) => act({ title: a ? 'Edit announcement' : 'New announcement', wide: true, method: a ? 'put' : 'post', url: a ? `/announcements/${a.id}` : '/announcements', initial: a && { ...a, ...a.target }, map: shape, submitLabel: 'Save draft', done: 'Draft saved', after, text: 'Nothing is sent yet. You see how many schools it reaches before you send it.', fields: fields(can) })

export function Announcements() {
  const { can } = useMe()
  const navigate = useNavigate()
  return (
    <Frame title="Notifications" actions={can('notifications.send', 'notifications.incident') && <Button look="primary" icon={Plus} onClick={() => form(can, null, (d) => navigate(`/notifications/${d.id}`))}>New announcement</Button>}>
      <DataTable url="/announcements" search="Search title" link={(a) => `/notifications/${a.id}`} empty="No announcements yet" filters={[{ name: 'status', label: 'Status', options: ['DRAFT', 'PENDING', 'SCHEDULED', 'SENT', 'CANCELLED'] }, { name: 'type', label: 'Importance', options: ['CRITICAL', 'SERVICE', 'PROMOTIONAL'] }]}
        columns={[{ label: 'Title', wrap: true, render: (a) => <span className="font-medium text-slate-900">{a.title}</span> }, { label: 'Importance', render: (a) => <Badge value={a.type} /> }, { label: 'By', render: (a) => a.channels.map(words).join(', ') }, { label: 'Status', render: (a) => <Badge value={a.status} /> }, { label: 'Schools', right: true, key: 'schoolCount' }, { label: 'Created', render: (a) => `${date(a.createdAt)}, ${a.createdBy}` }]} />
    </Frame>
  )
}

export function AnnouncementDetail() {
  const { id } = useParams()
  const { can } = useMe()
  const query = useQuery({ queryKey: [`/announcements/${id}`] })
  const send = async (a) => {
    let count
    try { count = (await http.post('/announcements/count', { target: a.target, type: a.type, channels: a.channels })).data } catch (e) { return toast(e.message, 'error') }
    openForm({ title: `Send "${a.title}"?`, submitLabel: a.scheduledAt ? 'Schedule' : 'Send now', text: <p>It reaches <b>{plural(count.schools, 'school')}</b> and <b>{plural(count.people, 'School Admin')}</b>{a.scheduledAt && ` on ${dateTime(a.scheduledAt)}`}. Emails cannot be recalled.{count.everyone && ' This goes to every school, so the Owner must approve it first.'}</p>, submit: async () => {
      const { data } = await http.post(`/announcements/${id}/send`, {})
      if (!data.duplicate) return announce(data, data.scheduled ? 'Scheduled' : 'Sending now')
      setTimeout(() => openForm({ title: 'Sent already?', submitLabel: 'Send anyway', text: 'An announcement with the same title was sent in the last 7 days.', submit: async () => announce((await http.post(`/announcements/${id}/send`, { confirmDuplicate: true })).data, 'Sending now') }))
    } })
  }
  return (
    <Ready query={query}>{(a) => {
      const t = a.target
      const only = [t.statuses?.length && t.statuses.map(words).join(', '), t.plans?.length && `plans: ${t.plans.join(', ')}`, t.states?.length && t.states.join(', '), t.boards?.length && t.boards.join(', '), t.module && `with module ${t.module}`, t.schoolIds?.length && `${t.schoolIds.length} chosen schools`].filter(Boolean)
      const edit = can('notifications.send', 'notifications.incident')
      return (
        <Page crumbs={[['Notifications', '/notifications']]} title={<>{a.title} <Badge value={a.status} /></>} actions={edit && <>
          {a.status === 'DRAFT' && <Button look="primary" onClick={() => send(a)}>Send</Button>}
          {['DRAFT', 'SCHEDULED'].includes(a.status) && <Button onClick={() => form(can, a)}>Edit</Button>}
          <Menu items={[['DRAFT', 'SCHEDULED'].includes(a.status) && ['Send a test to me', () => run('post', `/announcements/${id}/test`, {}, 'Test sent to your email')], ['DRAFT', 'PENDING', 'SCHEDULED'].includes(a.status) && ['Cancel', () => run('post', `/announcements/${id}/cancel`, {}, 'Cancelled'), true], a.status === 'SENT' && !a.withdrawnAt && ['Remove the banner', () => run('post', `/announcements/${id}/cancel`, {}, 'Banner removed'), true]]} /></>}>
          {a.withdrawnAt && <Note kind="warning">The banner was removed on {dateTime(a.withdrawnAt)}.</Note>}
          <div className="grid items-start gap-4 lg:grid-cols-2">
            <Card title="Message"><p className="text-sm whitespace-pre-line text-slate-900">{a.body}</p></Card>
            <Card title="Details"><Facts cols="grid-cols-2" items={[['About', words(a.kind)], ['Importance', words(a.type)], ['Sent by', a.channels.map(words).join(', ')], ['Goes to', only.length ? only.join('; ') : 'All live schools'], ['People', t.ownersOnly ? 'School owners only' : 'All School Admins'], ['Send time', a.scheduledAt ? dateTime(a.scheduledAt) : 'When you press Send'], a.startsAt && ['Maintenance', `${dateTime(a.startsAt)}, ${a.minutes} minutes`], a.bannerUntil && ['Banner until', dateTime(a.bannerUntil)], ['Created', `${dateTime(a.createdAt)}, ${a.createdBy}`], a.sentAt && ['Sent', dateTime(a.sentAt)]]} /></Card>
          </div>
          {a.stats.length > 0 && <Card title="Delivery" pad={false} actions={<Button small to={`/notifications/deliveries?announcementId=${id}`}>See each message</Button>}><Rows rowKey={(s) => s.channel + s.status} rows={a.stats} columns={[{ label: 'By', render: (s) => words(s.channel) }, { label: 'Status', render: (s) => <Badge value={s.status} /> }, { label: 'Messages', right: true, key: 'count' }]} /><p className="border-t border-slate-100 px-4 py-3 text-sm">{a.read} read{a.needsAck && `, ${a.ack} confirmed`}</p></Card>}
        </Page>
      )
    }}</Ready>
  )
}

export function Deliveries() {
  const { can } = useMe()
  return (
    <Frame title="Delivery log" about="Every message the platform sent. Codes and links are never stored.">
      <DataTable url="/deliveries" search="Search address or subject" exportable empty="No messages yet" filters={[{ name: 'status', label: 'Status', options: ['QUEUED', 'SENT', 'FAILED', 'SKIPPED'] }, { name: 'channel', label: 'Channel', options: ['EMAIL', 'BANNER', 'SMS', 'WHATSAPP', 'PUSH'] }]}
        extra={(d) => <Card title="Last 30 days"><Facts cols="grid-cols-2 sm:grid-cols-4" items={['SENT', 'QUEUED', 'FAILED', 'SKIPPED'].map((s) => [words(s), d.counts[s] ?? 0])} /></Card>}
        columns={[{ label: 'When', render: (d) => dateTime(d.createdAt) }, { label: 'To', wrap: true, key: 'recipient' }, { label: 'Subject', wrap: true, key: 'subject' }, { label: 'By', render: (d) => words(d.channel) }, { label: 'Status', wrap: true, render: (d) => <><Badge value={d.status} />{d.error && <span className="block text-xs text-slate-500">{d.error}</span>}</> }]}
        actions={can('notifications.send', 'notifications.incident') ? (d) => d.channel === 'EMAIL' && ['FAILED', 'SKIPPED'].includes(d.status) && d.body !== '(hidden)' ? [['Send again', () => run('post', `/deliveries/${d.id}/retry`, {}, 'Sending again')]] : [] : undefined} />
    </Frame>
  )
}

export function Templates() {
  const { can } = useMe()
  const query = useQuery({ queryKey: ['/templates'] })
  const mayEdit = (t) => can('notifications.templates') || (can('notifications.billing') && t.group === 'BILLING')
  const edit = (t) => act({ title: t.name, wide: true, method: 'put', url: `/templates/${t.key}`, initial: t, done: 'Template saved', text: <>You can use: {[...t.variables, 'platform'].filter((v, i, l) => l.indexOf(v) === i).map((v) => <code key={v} className="mr-1.5 rounded bg-slate-100 px-1 text-xs">{`{{${v}}}`}</code>)}</>, fields: [{ name: 'subject', label: 'Subject', required: true }, { name: 'body', label: 'Message', type: 'textarea', rows: 10, required: true }, REASON] })
  return (
    <Frame title="Message templates" about="The emails the platform sends by itself.">
      <Card pad={false}><Ready query={query}>{(rows) => <Rows rowKey={(t) => t.key} rows={rows} columns={[{ label: 'Template', wrap: true, render: (t) => <><span className="font-medium text-slate-900">{t.name}</span><span className="block text-xs text-slate-500">{t.subject}</span></> }, { label: 'Group', render: (t) => words(t.group) }, { label: 'Change needs', render: (t) => (t.critical ? 'Owner approval' : 'No approval') }, { label: 'Version', right: true, key: 'version' }, { label: 'Changed', render: (t) => date(t.updatedAt) }]} actions={(t) => (mayEdit(t) ? [['Edit', () => edit(t)]] : [])} />}</Ready></Card>
    </Frame>
  )
}
