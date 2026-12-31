import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { http, post } from '../lib/api.js'
import { newPassword } from '../lib/fields.js'
import { useMe } from '../lib/me.js'
import { Button, Card, Form, Loading, Note, Page, Problem } from '../ui/kit.jsx'

const when = (v) => new Date(v).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
/** Turns the browser's long description into "Chrome on Windows". */
function deviceName(ua) {
  const browser = [['Edg/', 'Edge'], ['OPR/', 'Opera'], ['Firefox/', 'Firefox'], ['Chrome/', 'Chrome'], ['Safari/', 'Safari']].find(([k]) => ua.includes(k))?.[1]
  const system = [['Android', 'Android'], ['iPhone', 'iPhone'], ['iPad', 'iPad'], ['Windows', 'Windows'], ['Mac OS', 'Mac'], ['Linux', 'Linux']].find(([k]) => ua.includes(k))?.[1]
  return browser && system ? `${browser} on ${system}` : 'Unknown device'
}

export default function Profile() {
  const { user, school } = useMe()
  const sessions = useQuery({ queryKey: ['/auth/sessions'] })
  const [round, setRound] = useState(0)
  const [problem, setProblem] = useState(null)
  const change = async ({ current, password, again }) => {
    if (password !== again) throw new Error('The two new passwords are not the same')
    await post('/auth/change-password', { current, password })
    setRound(round + 1)
    sessions.refetch()
  }
  const end = async (id) => {
    setProblem(null)
    try {
      await http.delete(`/auth/sessions/${id}`)
      sessions.refetch()
    } catch (e) { setProblem(e.message) }
  }
  const facts = [['Name', user.name], ['Email', user.email], ['Phone', user.phone], ['Designation', user.designation || '–'], ['Role', user.isOwner ? 'School Admin (account owner)' : 'School Admin'], ['School', school.name]]
  return (
    <Page title="My profile">
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Card title="Details">
          <dl className="grid gap-4 sm:grid-cols-2">{facts.map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-xs text-slate-500">{label}</dt><dd className="mt-0.5 text-sm break-words text-slate-900">{value}</dd></div>)}</dl>
        </Card>
        <Card title="Change password">
          {round > 0 && <div className="mb-4"><Note>Password changed. Your other devices were signed out.</Note></div>}
          <Form key={round} submitLabel="Change password" submit={change} fields={[{ name: 'current', label: 'Current password', type: 'password', autoComplete: 'current-password' }, ...newPassword()]} />
        </Card>
      </div>
      <Card title="My signed-in devices">
        {problem && <p role="alert" className="mb-3 text-sm text-red-700">{problem}</p>}
        {sessions.error ? <Problem message={sessions.error.message} retry={sessions.refetch} /> : !sessions.data ? <Loading /> : (
          <ul className="divide-y divide-slate-100">
            {sessions.data.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <div className="min-w-0"><p className="font-medium text-slate-900">{deviceName(s.device ?? '')}</p><p className="text-xs text-slate-500">Last used {when(s.lastSeenAt)}</p></div>
                {s.current ? <span className="rounded-full bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-800">This device</span> : <Button onClick={() => end(s.id)}>Sign out</Button>}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </Page>
  )
}
