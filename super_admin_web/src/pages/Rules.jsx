import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Pencil } from 'lucide-react'
import { act, announce, http, REASON } from '../lib/api.js'
import { openForm, openView } from '../lib/overlay.js'
import { useMe } from '../lib/me.js'
import { date, dateInput, dateTime } from '../lib/format.js'
import { Badge, Button, Card, Facts, Note, Page, Ready, Tabs } from '../ui/kit.jsx'
import { Rows } from '../ui/DataTable.jsx'
import PageForm from '../ui/PageForm.jsx'

// Every board that has rules. Add the next one here and in apps/api/src/data/rules.js.
const BOARDS = ['CBSE']
const isBoard = (scope) => BOARDS.includes(scope)
const HOME = '/masters/board-rules'
const STATES = `${HOME}/states`
const MASTERS = ['Masters', '/masters']
const api = (scope) => `/rules/${encodeURIComponent(scope)}`
const home = (scope) => `${isBoard(scope) ? HOME : STATES}/${encodeURIComponent(scope)}`
const Frame = ({ children, crumbs = [], ...rest }) => <Page crumbs={[MASTERS, ...crumbs]} {...rest}><Tabs items={[...BOARDS.map((b) => [b, home(b)]), ['State age limits', STATES]]} />{children}</Page>

/** Rule text, with web addresses as links. */
const Text = ({ children }) => <span className="whitespace-pre-line">{String(children).split(/(https?:\/\/\S+)/).map((x, i) => (i % 2 ? <a key={i} className="link break-all" href={x} target="_blank" rel="noreferrer">{x}</a> : x))}</span>
const Summary = ({ rows }) => <Facts cols="grid-cols-1" items={rows.map(([label, value]) => [label, <Text key={label}>{value}</Text>])} />

function RuleSet({ scope }) {
  const { can } = useMe()
  const navigate = useNavigate()
  const query = useQuery({ queryKey: [api(scope)] })
  const edit = (from) => navigate(`${home(scope)}/edit${from ? `?from=${from}` : ''}`)
  const cancel = (v) => act({ title: `Cancel version ${v.version}`, url: `${api(scope)}/cancel`, extra: { version: v.version }, submitLabel: 'Cancel version', danger: true, done: 'Version cancelled', text: `It would have started on ${date(v.effectiveFrom)}. Schools keep the rules they have now.`, fields: [REASON] })
  return (
    <Ready query={query}>{(d) => {
      const next = d.versions.filter((v) => v.state === 'SCHEDULED')
      const free = can('rules.edit') && !d.pending
      return <>
        {d.pending && <Note kind="warning">{d.pending.title} is waiting for approval. Asked by {d.pending.requestedBy} on {date(d.pending.createdAt)}. You can change these rules again after it is decided.</Note>}
        {next.map((v) => <Note key={v.id}>Version {v.version} starts on {date(v.effectiveFrom)}. {v.reason}</Note>)}
        {d.current?.unchecked.length > 0 && <Note kind="warning">Not yet compared with the official document: {d.current.unchecked.join('; ')}. Read the document, then edit the rules and tick the source as checked.</Note>}
        <Card title={d.current ? `Rules in use, version ${d.current.version}` : 'Rules in use'} actions={free && <Button small look="primary" icon={Pencil} onClick={() => edit()}>{d.latest ? 'Edit' : 'Add age limits'}</Button>}>
          {d.current ? <><p className="mb-4 text-sm text-slate-500">Since {date(d.current.effectiveFrom)}</p><Summary rows={d.current.summary} /></> : <p className="text-sm text-slate-500">No age limits are set for {scope} yet.</p>}
        </Card>
        <Card title="Versions" pad={false}>
          <Rows rows={d.versions} empty="No versions yet" columns={[
            { label: 'Version', render: (v) => <button type="button" className="link" onClick={() => openView(`Version ${v.version}`, <Summary rows={v.summary} />, true)}>Version {v.version}</button> },
            { label: 'Status', render: (v) => <Badge value={v.state} tone={v.state === 'CANCELLED' ? 'red' : undefined}>{{ ACTIVE: 'In use', SCHEDULED: 'Not started', ENDED: 'Replaced', CANCELLED: 'Cancelled' }[v.state]}</Badge> },
            { label: 'Starts', render: (v) => date(v.effectiveFrom) }, { label: 'Changed by', key: 'changedBy' }, { label: 'Approved by', render: (v) => v.approvedBy ?? '–' }, { label: 'Saved', render: (v) => dateTime(v.createdAt) }, { label: 'Reason', wrap: true, key: 'reason' },
          ]} actions={free ? (v) => [v.version !== d.latest && ['Use these values again', () => edit(v.version)], v.state === 'SCHEDULED' && v.version === d.latest && ['Cancel this version', () => cancel(v), true]] : undefined} />
        </Card>
      </>
    }}</Ready>
  )
}

export function BoardRules() {
  const { board } = useParams()
  if (!isBoard(board)) return <Navigate replace to={home(BOARDS[0])} />
  return <Frame title="Board rules" about={`Every ${board} school follows these rules for admissions. Schools can be stricter, but never less strict.`}><RuleSet key={board} scope={board} /></Frame>
}
export function StateRule() {
  const { state } = useParams()
  return <Frame title={state} crumbs={[['State age limits', STATES]]}><RuleSet key={state} scope={state} /></Frame>
}
export function StateRules() {
  const query = useQuery({ queryKey: ['/rules'] })
  const classOne = (v) => { const a = v?.rules.ages.find((x) => x.class === 'Class 1'); return a ? `${a.min}${a.max === null ? ' or more' : ` to ${a.max}`} years` : '–' }
  return (
    <Frame title="State age limits" about="The state government decides the age for each class. A school follows the limits of the state it is in.">
      <Ready query={query}>{(rows) => {
        const missing = rows.filter((x) => x.schools && !x.current)
        return <>
          {missing.length > 0 && <Note kind="warning">Schools are waiting for age limits in: {missing.map((x) => x.state).join(', ')}.</Note>}
          <Card pad={false}><Rows rows={[...rows].sort((a, b) => b.schools - a.schools || a.state.localeCompare(b.state))} rowKey={(x) => x.state} link={(x) => home(x.state)} columns={[
            { label: 'State', render: (x) => <span className="text-slate-900">{x.state}</span> },
            { label: 'Status', render: (x) => (!x.current ? <Badge tone={x.next ? 'blue' : 'slate'}>{x.next ? `Starts ${date(x.next.effectiveFrom)}` : 'Not set'}</Badge> : x.current.unchecked.length ? <Badge tone="amber">Set, not checked</Badge> : <Badge tone="green">Set</Badge>) },
            { label: 'Age counted on', render: (x) => (x.current ? x.current.summary[0][1] : '–') }, { label: 'Class 1 age', render: (x) => classOne(x.current) }, { label: 'Schools', right: true, key: 'schools' },
          ]} /></Card>
        </>
      }}</Ready>
    </Frame>
  )
}

const h = (name, label, more) => ({ name, label, half: true, required: true, ...more })
const sourceFields = [
  { name: 'notes', label: 'Other rules', type: 'textarea', rows: 5, hint: 'One rule on each line. Schools read these; the system does not check them.' },
  { name: 'sources', label: 'Where the rules come from', type: 'rows', required: true, add: 'Add source', columns: [{ name: 'covers', label: 'What it covers' }, { name: 'url', label: 'Web address', type: 'url' }, { name: 'checked', label: 'Checked with the official document', type: 'checkbox' }] },
]
function sectionsFor(scope, { classes, months, when, late }) {
  const month = months.map((label, i) => ({ value: i + 1, label }))
  const numbers = Array.from({ length: 12 }, (_, i) => ({ value: i + 1, label: `Class ${i + 1}` }))
  const day = { type: 'number', min: 1, max: 31 }
  const upper = (s) => s[0].toUpperCase() + s.slice(1)
  if (!isBoard(scope)) return [
    { title: 'Date', fields: [h('cutDay', 'Age is counted on day', day), h('cutMonth', 'Month', { type: 'select', options: month })] },
    { title: 'Ages', fields: [{ name: 'ages', label: 'Age for each class, in years', type: 'rows', required: true, add: 'Add class', hint: 'List only the classes the state has a limit for. Leave the oldest age empty if there is none.', columns: [{ name: 'class', label: 'Class', type: 'select', options: classes }, { name: 'min', label: 'Youngest', type: 'number', min: 1, max: 25, step: 0.5 }, { name: 'max', label: 'Oldest', type: 'number', min: 1, max: 25, step: 0.5, optional: true }] }] },
    { title: 'More', fields: sourceFields },
  ]
  return [
    { title: 'Last date to join', fields: [h('lastDay', 'Day', day), h('lastMonth', 'Month', { type: 'select', options: month }), h('lastDateFrom', 'For this class and above', { type: 'select', options: numbers }), h('late', 'After the last date', { type: 'select', options: Object.entries(late).map(([value, label]) => ({ value, label })) })] },
    { title: 'Who can join', fields: [
      h('passFrom', 'Must have passed the previous class, from', { type: 'select', options: numbers }), h('approvalDays', "Board's approval needed within (days)", { type: 'number', min: 1, max: 365, hint: 'For students from another board in the classes below' }),
      { name: 'noDirect', label: 'No direct admission in', type: 'checks', options: numbers },
      { name: 'recognisedOnly', type: 'checkbox', label: 'The previous school must be recognised' },
    ] },
    { title: 'Students in a section', fields: [h('sectionLimit', 'Normal limit', { type: 'number', min: 1, max: 100 }), h('sectionMax', 'Limit in special cases', { type: 'number', min: 1, max: 100, hint: 'Use the normal limit if there are no special cases' }), { name: 'sectionMaxFor', label: 'Special cases', type: 'textarea', rows: 2 }] },
    { title: 'Documents', fields: [{ name: 'documents', label: 'Documents a student must give', type: 'rows', required: true, add: 'Add document', columns: [{ name: 'name', label: 'Document' }, { name: 'when', label: 'Who must give it', type: 'select', options: Object.entries(when).map(([value, label]) => ({ value, label: upper(label) })) }, { name: 'from', label: 'First class', type: 'select', options: numbers, value: 1 }, { name: 'to', label: 'Last class', type: 'select', options: numbers, value: 12 }] }] },
    { title: 'More', fields: sourceFields },
  ]
}
export function EditRules() {
  const { board, state } = useParams()
  const scope = state ?? board
  const [search] = useSearchParams()
  const navigate = useNavigate()
  const { can } = useMe()
  // Read once: a refresh in the background must not replace what is being typed.
  const query = useQuery({ queryKey: [api(scope), { editing: true }], staleTime: Infinity, gcTime: 0 })
  const title = isBoard(scope) ? `Edit ${scope} rules` : `Age limits for ${scope}`
  const save = (d) => (rules) => openForm({
    title: 'When do the new rules start?', submitLabel: can('owner.approve') ? 'Publish' : 'Ask the Owner',
    text: `${can('owner.approve') ? 'The rules are published at once.' : 'The Owner must approve this before schools see it.'} Admissions that are already approved do not change.`,
    fields: [{ name: 'effectiveFrom', label: 'Start date', type: 'date', required: true, value: dateInput(d.earliest), min: dateInput(d.earliest) }, { ...REASON, hint: 'Name the circular or order. At least 5 characters.' }],
    submit: async (v) => { announce((await http.put(api(scope), { ...v, rules, baseVersion: d.latest })).data, 'Rules published'); navigate(home(scope)); return true },
  })
  return (
    <Page title={title} crumbs={[MASTERS, state ? ['State age limits', STATES] : ['Board rules', HOME], [scope, home(scope)]]}>
      <Ready query={query}>{(d) => {
        const from = Number(search.get('from')) || d.latest
        const start = d.versions.find((v) => v.version === from)?.rules
        if (d.pending) return <Note kind="warning">{d.pending.title} is waiting for approval. You can change these rules after it is decided.</Note>
        return <>
          {from !== d.latest && <Note>These are the values of version {from}. Nothing changes until you save.</Note>}
          <Card className="max-w-4xl"><PageForm sections={sectionsFor(scope, d.options)} initial={start} submit={save(d)} submitLabel="Continue" /></Card>
        </>
      }}</Ready>
    </Page>
  )
}
