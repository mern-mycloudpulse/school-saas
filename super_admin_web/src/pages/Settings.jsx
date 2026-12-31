import { Navigate, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { CloudDownload, Plus } from 'lucide-react'
import { act, announce, http, REASON, run } from '../lib/api.js'
import { openForm, openView } from '../lib/overlay.js'
import { useMe } from '../lib/me.js'
import { actionName, date, dateTime, today, words } from '../lib/format.js'
import { Badge, Button, Card, Facts, Note, Page, Ready, Tabs } from '../ui/kit.jsx'
import DataTable, { Rows } from '../ui/DataTable.jsx'
import PageForm from '../ui/PageForm.jsx'

const n = (name, label, more) => ({ name, label, type: 'number', required: true, half: true, ...more })
const t = (name, label, more) => ({ name, label, half: true, ...more })
const list = (v) => String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean)
const daysField = (name, label) => t(name, label, { hint: 'Days, separated by commas' })
const joined = (keys) => ({ read: (v) => ({ ...v, ...Object.fromEntries(keys.map((k) => [k, v[k].join(', ')])) }), write: (v) => ({ ...v, ...Object.fromEntries(keys.map((k) => [k, list(v[k])])) }) })
const slaKeys = ['P1', 'P2', 'P3', 'P4']
const inHours = (s, kind) => (s[`${kind}Hours`] ? `${s[`${kind}Hours`]}h` : `${s[`${kind}Days`]}d`)
const fromText = (v, kind) => { const m = /^(\d+)\s*(h|d)/i.exec(v ?? ''); if (!m) throw new Error('Write times as 4h (hours) or 2d (working days)'); return { [`${kind}${m[2].toLowerCase() === 'h' ? 'Hours' : 'Days'}`]: Number(m[1]) } }

const SECTIONS = {
  branding: { title: 'Branding', fields: [t('platformName', 'Platform name', { required: true }), t('tagline', 'Tagline'), t('primaryColor', 'Main colour', { type: 'color', required: true }), t('defaultDomain', 'Main domain', { hint: 'School addresses end with this' }), { name: 'emailFooter', label: 'Text under every email', type: 'textarea' }] },
  general: { title: 'General', fields: [t('timeZone', 'Time zone', { required: true, hint: 'Fixed after launch' }), t('currency', 'Currency', { required: true, hint: 'Fixed after launch' }), t('dateFormat', 'Date format'), t('languages', 'Languages', { hint: 'Codes separated by commas, such as en, hi' }), n('financialYearStart', 'Financial year starts in month', { min: 1, max: 12 })], ...joined(['languages']) },
  tax: { title: 'Tax and company', about: 'These details are printed on every invoice. Issued invoices never change.', fields: [t('legalName', 'Legal company name', { half: false }), { name: 'address', label: 'Registered address', type: 'textarea' }, t('taxNumber', 'GST number'), t('taxLabel', 'Tax name', { required: true }), { name: 'rates', label: 'Tax rates', type: 'textarea', required: true, hint: 'One per line: rate, start date. Example: 18, 2017-07-01' }],
    read: (v) => ({ ...v, rates: v.rates.map((r) => `${r.rate}, ${r.from}`).join('\n') }), write: (v) => ({ ...v, rates: v.rates.split('\n').filter((l) => l.trim()).map((l) => { const [rate, from] = list(l); return { rate, from } }) }) },
  billing: { title: 'Billing rules', fields: [t('invoicePrefix', 'Invoice number starts with', { required: true }), t('creditPrefix', 'Credit note number starts with', { required: true }), n('paymentTermDays', 'Days to pay an invoice'), n('graceDays', 'Grace days after a missed renewal'), n('renewalInvoiceDays', 'Send renewal invoice (days before)'), daysField('renewalReminders', 'Remind before renewal'), daysField('overdueReminders', 'Remind after the due date'), n('reconcileDays', 'Flag unmatched money after (days)'), { name: 'refundLimit', label: 'Finance can approve credits up to', type: 'money', required: true, half: true, hint: 'More than this needs the Owner' }, n('discountLimit', 'Discount without approval (%)', { max: 100 }), { name: 'autoSuspend', type: 'checkbox', label: 'Suspend by itself when the grace period ends', hint: 'If off, a request goes to Approvals instead' }, { name: 'bankDetails', label: 'Bank details on invoices', type: 'textarea' }], ...joined(['renewalReminders', 'overdueReminders']) },
  subscriptions: { title: 'Trials and limits', fields: [n('trialDays', 'Trial length (days)'), n('maxTrialExtensionDays', 'Trial extension without approval (days)'), n('conversionDays', 'Read-only days after a trial'), n('usageWarning', 'Warn at this % of a limit'), n('overagePercent', 'Allow this % over a limit')] },
  security: { title: 'Security', fields: [n('minPassword', 'Shortest password'), n('maxFailedLogins', 'Lock after wrong passwords'), n('codeMinutes', 'Email code works for (minutes)'), n('idleMinutes', 'Sign out after no activity (minutes)'), n('sessionHours', 'Longest sign-in (hours)'), n('reauthMinutes', 'Ask the password again after (minutes)'), n('inviteHours', 'Invite link works for (hours)'), t('ipAllowList', 'Only allow these network addresses', { half: false, hint: 'Separate with commas. Leave empty to allow all.' })], ...joined(['ipAllowList']) },
  support: { title: 'Support rules', fields: [...slaKeys.flatMap((p) => [t(`${p}respond`, `${words(p)}: first reply in`, { required: true, hint: '4h is hours, 2d is working days' }), t(`${p}resolve`, `${words(p)}: solve in`, { required: true })]), n('impersonationMinutes', 'Support view lasts (minutes)'), n('autoCloseDays', 'Close resolved tickets after (days)'), n('reopenDays', 'Can be reopened for (days)'), daysField('waitReminders', 'Remind a waiting school after'), n('attachmentMb', 'Largest attachment (MB)')],
    read: ({ sla, ...v }) => ({ ...v, waitReminders: v.waitReminders.join(', '), ...Object.fromEntries(slaKeys.flatMap((p) => [[`${p}respond`, inHours(sla[p], 'respond')], [`${p}resolve`, inHours(sla[p], 'resolve')]])) }),
    write: (v) => ({ ...Object.fromEntries(Object.entries(v).filter(([k]) => !/^P\dres/.test(k))), waitReminders: list(v.waitReminders), sla: Object.fromEntries(slaKeys.map((p) => [p, { ...fromText(v[`${p}respond`], 'respond'), ...fromText(v[`${p}resolve`], 'resolve') }])) }) },
  notifications: { title: 'Message rules', fields: [n('quietFrom', 'Quiet hours from (0 to 23)', { max: 23 }), n('quietTo', 'Quiet hours to (0 to 23)', { max: 23, hint: 'Only critical messages go out in quiet hours' }), n('maxRetries', 'Try a failed email again (times)'), n('alertEscalationHours', 'Tell the Owner about open alerts after (hours)')] },
  health: { title: 'Health score', about: 'How the school health report is calculated. The four weights add up to 100.', fields: [n('loginWeight', 'Sign-in weight'), n('attendanceWeight', 'Attendance use weight'), n('paymentWeight', 'Payment weight'), n('ticketWeight', 'Ticket weight'), n('healthyFrom', 'Healthy from score'), n('watchFrom', 'Watch from score')] },
  retention: { title: 'Data retention', fields: [n('exportDays', 'Cancelled schools can export for (days)'), n('retentionDays', 'Keep archived schools for (days)'), n('moduleExportDays', 'Export window after a module ends (days)'), n('auditActiveMonths', 'Audit log quick search (months)'), { name: 'backupNote', label: 'Backup note', type: 'textarea' }] },
  maintenance: { title: 'Maintenance mode', about: 'Stops changes on the whole platform. People who manage maintenance can still work.', fields: [{ name: 'enabled', type: 'checkbox', label: 'Maintenance mode is on' }, t('mode', 'Type', { type: 'select', required: true, options: [{ value: 'READ_ONLY', label: 'People can look but not change' }, { value: 'DOWNTIME', label: 'Nobody can use it' }] }), { name: 'message', label: 'Message', type: 'textarea' }] },
}

function Frame({ children, ...rest }) {
  const { can } = useMe()
  const { data = {} } = useQuery({ queryKey: ['/settings'] })
  return <Page {...rest}><Tabs items={[...Object.entries(SECTIONS).filter(([k]) => data[k]).map(([k, s]) => [s.title, `/settings/${k}`]), can('settings.integrations', 'settings.tax', 'settings.view') && ['Integrations', '/settings/integrations'], can('settings.legal', 'settings.view') && ['Legal documents', '/settings/legal'], can('settings.backup', 'settings.view') && ['Backups', '/settings/backups']]} />{children}</Page>
}
export function SettingsHome() {
  const query = useQuery({ queryKey: ['/settings'] })
  return <Ready query={query}>{(d) => <Navigate replace to={`/settings/${Object.keys(SECTIONS).find((k) => d[k]) ?? 'integrations'}`} />}</Ready>
}

function History({ k }) {
  const query = useQuery({ queryKey: [`/settings/${k}/history`] })
  const { data } = useQuery({ queryKey: ['/settings'] })
  const back = (v) => act({ title: `Go back to version ${v.version}`, url: `/settings/${k}/rollback`, extra: { version: v.version }, submitLabel: 'Go back', done: 'Setting restored', fields: [REASON] })
  return <Card title="Versions" pad={false}><Ready query={query}>{(rows) => <Rows rows={rows} columns={[{ label: 'Version', key: 'version' }, { label: 'When', render: (v) => dateTime(v.at) }, { label: 'By', key: 'by' }, { label: 'Reason', wrap: true, key: 'reason' }]} actions={(v) => [['See values', () => openView(`Version ${v.version}`, <pre className="text-xs whitespace-pre-wrap">{JSON.stringify(v.value, null, 2)}</pre>)], data?.[k].canEdit && v.version !== data[k].version && ['Go back to this', () => back(v)]]} />}</Ready></Card>
}
export function SettingSection() {
  const { key } = useParams()
  const query = useQuery({ queryKey: ['/settings'] })
  const s = SECTIONS[key]
  if (!s) return <Navigate replace to="/settings" />
  const save = (values) => {
    const value = s.write ? s.write(values) : values
    // Empty boxes are saved as empty text, not as "nothing".
    const clean = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, v ?? '']))
    return openForm({ title: `Save ${s.title.toLowerCase()}`, text: query.data[key].critical ? 'This setting is critical. Another person must approve the change.' : undefined, fields: [REASON], submit: async ({ reason }) => announce((await http.put(`/settings/${key}`, { value: clean, reason })).data, 'Setting saved') })
  }
  return (
    <Frame title={s.title} about={s.about}>
      <Ready query={query}>{(d) => (d[key] ? <>
        <Card className="max-w-3xl"><PageForm key={`${key}-${d[key].version}`} fields={s.fields} initial={s.read ? s.read(d[key].value) : d[key].value} submit={save} disabled={!d[key].canEdit} />{!d[key].canEdit && <p className="mt-4 text-sm text-slate-500">You can see this but not change it.</p>}</Card>
        <History key={key} k={key} />
      </> : <Note>You do not have access to this setting.</Note>)}</Ready>
    </Frame>
  )
}

export function Integrations() {
  const { can } = useMe()
  const query = useQuery({ queryKey: ['/integrations'] })
  const test = async (i) => { const out = await run('post', `/integrations/${i.key}/test`, {}, false); if (out) openView(i.name, out.ok ? <p>It works.</p> : <Note kind="critical">{out.error}</Note>) }
  return (
    <Frame title="Integrations" about="Keys are kept only in apps/api/.env.local on the server. They are never shown here.">
      <div className="grid gap-4 md:grid-cols-2"><Ready query={query}>{(rows) => rows.map((i) => (
        <Card key={i.key} title={i.name} actions={i.ready && can('settings.integrations', 'settings.tax') && <Button small onClick={() => test(i)}>Test</Button>}>
          <p className="mb-3 text-sm text-slate-500">{i.purpose}</p>
          <Facts cols="grid-cols-2" items={[['Status', !i.supported ? <Badge key="b">No provider chosen yet</Badge> : !i.ready ? <Badge key="b" tone="amber">Not set up</Badge> : i.lastTestOk === false ? <Badge key="b" tone="red">Not working</Badge> : i.lastTestOk ? <Badge key="b" tone="green">Working</Badge> : <Badge key="b" tone="blue">Set up, not tested</Badge>], i.account && ['Account', i.account], i.mode && ['Mode', i.mode], i.lastTestAt && ['Last test', dateTime(i.lastTestAt)], i.lastError && ['Error', i.lastError]]} />
        </Card>
      ))}</Ready></div>
    </Frame>
  )
}

export function Legal() {
  const { can } = useMe()
  const query = useQuery({ queryKey: ['/legal'] })
  const publish = () => act({ title: 'Publish a new version', wide: true, url: '/legal', submitLabel: 'Ask for approval', text: 'Another Owner must approve it. Then every school is told.', fields: [{ name: 'type', label: 'Type', type: 'select', required: true, half: true, options: [{ value: 'TERMS', label: 'Terms of service' }, { value: 'PRIVACY', label: 'Privacy policy' }, { value: 'DPA', label: 'Data processing agreement' }, { value: 'CONSENT', label: 'Consent text' }] }, { name: 'effectiveAt', label: 'Applies from', type: 'date', required: true, half: true, value: today() }, { name: 'title', label: 'Title', required: true }, { name: 'body', label: 'Text', type: 'textarea', rows: 14, required: true, hint: 'Have a lawyer check the text first' }, REASON] })
  return (
    <Frame title="Legal documents" actions={can('settings.legal') && <Button look="primary" icon={Plus} onClick={publish}>New version</Button>}>
      <Card pad={false}><Ready query={query}>{({ docs, schools }) => <Rows rows={docs} empty="No documents yet. Add your terms and privacy policy before schools join." columns={[{ label: 'Document', wrap: true, render: (d) => <button type="button" className="link text-left" onClick={() => openView(d.title, <p className="whitespace-pre-line">{d.body}</p>, true)}>{d.title}</button> }, { label: 'Type', render: (d) => words(d.type) }, { label: 'Version', right: true, key: 'version' }, { label: 'From', render: (d) => date(d.effectiveAt) }, { label: 'Accepted', render: (d) => `${d._count.acceptances} of ${schools} schools` }, { label: 'Published by', key: 'publishedBy' }]} />}</Ready></Card>
    </Frame>
  )
}

const NEXT = { APPROVED: 'Mark as restored', RESTORED: 'Mark as checked', VERIFIED: 'Mark as switched' }
export function Backups() {
  const { can } = useMe()
  const query = useQuery({ queryKey: ['/restores'] })
  return (
    <Frame title="Backups" actions={can('settings.backup') && <Button look="primary" icon={CloudDownload} onClick={() => act({ title: 'Ask for a restore', url: '/restores', submitLabel: 'Ask the Owner', fields: [{ name: 'target', label: 'What to restore, and to which time', required: true, placeholder: 'Whole database, 30 Dec 2026, 6 PM' }, REASON] })}>Ask for a restore</Button>}>
      <Note>Supabase makes the database backups. What you get depends on your Supabase plan, so check it under Database, Backups in Supabase. This page keeps the request, the approval and the steps of each restore.</Note>
      <Card pad={false}><Ready query={query}>{(rows) => <Rows rows={rows} empty="No restores yet" columns={[{ label: 'Restore', wrap: true, key: 'target' }, { label: 'Status', render: (x) => <Badge value={x.status} /> }, { label: 'Asked by', key: 'requestedBy' }, { label: 'Reason', wrap: true, key: 'reason' }, { label: 'When', render: (x) => dateTime(x.createdAt) }]} actions={can('settings.backup') ? (x) => NEXT[x.status] ? [[NEXT[x.status], () => run('post', `/restores/${x.id}/step`, {}, 'Step saved')]] : [] : undefined} />}</Ready></Card>
    </Frame>
  )
}

const auditTabs = <Tabs items={[['Audit log', '/audit', true], ['Downloads', '/audit/exports']]} />
const json = (v) => (v ? <pre className="max-h-72 overflow-auto rounded bg-slate-50 p-3 text-xs whitespace-pre-wrap">{JSON.stringify(v, null, 2)}</pre> : <p className="text-slate-500">Nothing</p>)
const details = (a) => openView(actionName(a.action), <div className="space-y-4"><Facts items={[['When', dateTime(a.at)], ['Who', a.userName], ['Roles', a.roles.map(words).join(', ')], ['School', a.school], ['Item', `${a.entity} ${a.entityId ?? ''}`], ['Result', words(a.result)], ['Device', a.device], ['Address', a.ip], ['Reason', a.reason]]} /><div className="grid gap-4 sm:grid-cols-2"><div><p className="mb-1 font-medium">Before</p>{json(a.before)}</div><div><p className="mb-1 font-medium">After</p>{json(a.after)}</div></div></div>, true)
const AREAS = [['auth', 'Sign-in'], ['schools', 'Schools'], ['subscriptions', 'Subscriptions'], ['plans', 'Plans'], ['billing', 'Billing'], ['users', 'Users'], ['roles', 'Roles'], ['modules', 'Modules'], ['support', 'Support'], ['rules', 'Masters: board rules'], ['announcements', 'Announcements'], ['settings', 'Settings'], ['approval', 'Approvals'], ['impersonation', 'Support views'], ['export', 'Downloads']]
export function AuditLog() {
  return (
    <Page title="Audit log" about="Who did what and when. Nobody can change or delete these records, not even an Owner.">
      {auditTabs}
      <DataTable url="/audit" search="Search person, action, reason" exportable filters={[{ name: 'action', label: 'Area', options: AREAS }, { name: 'result', label: 'Result', options: ['SUCCESS', 'FAILURE', 'BLOCKED'] }, { name: 'from', label: 'From', type: 'date' }, { name: 'to', label: 'To', type: 'date' }]}
        columns={[{ label: 'When', render: (a) => dateTime(a.at) }, { label: 'Who', wrap: true, key: 'userName' }, { label: 'Action', wrap: true, render: (a) => <button type="button" className="link text-left" onClick={() => details(a)}>{actionName(a.action)}</button> }, { label: 'School', wrap: true, render: (a) => a.school ?? '–' }, { label: 'Result', render: (a) => <Badge value={a.result} /> }, { label: 'Reason', wrap: true, render: (a) => a.reason ?? '–' }]} />
    </Page>
  )
}
export function ExportLog() {
  const { can } = useMe()
  return <Page title="Downloads" about="Every list or report that was downloaded.">{can('audit.view') && auditTabs}<DataTable url="/exports" empty="No downloads yet" columns={[{ label: 'When', render: (e) => dateTime(e.at) }, { label: 'What', key: 'name' }, { label: 'Who', key: 'user' }, { label: 'Rows', right: true, key: 'rows' }, { label: 'Filters', wrap: true, render: (e) => Object.entries(e.filters).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join(', ') || 'None' }]} /></Page>
}
