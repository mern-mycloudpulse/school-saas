import { useEffect, useState } from 'react'
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { http, queryClient } from '../lib/api.js'
import { useMe } from '../lib/me.js'
import AuthShell from '../ui/AuthShell.jsx'
import PageForm from '../ui/PageForm.jsx'
import { Loading, Note } from '../ui/kit.jsx'

const post = (url, data) => http.post(url, data).then((r) => r.data)

function Code({ challenge, back }) {
  const navigate = useNavigate()
  const from = useLocation().state?.from
  const [wait, setWait] = useState(30)
  const [message, setMessage] = useState(null)
  useEffect(() => {
    if (wait <= 0) return
    const t = setTimeout(() => setWait(wait - 1), 1000)
    return () => clearTimeout(t)
  }, [wait])
  const verify = async ({ code }) => {
    await post('/auth/verify', { challengeId: challenge.challengeId, code })
    queryClient.clear()
    navigate(from ?? '/', { replace: true })
  }
  const resend = async () => {
    try {
      await post('/auth/resend', { challengeId: challenge.challengeId })
      setWait(30)
      setMessage('We sent a new code. Only the newest code works.')
    } catch (e) { setMessage(e.message) }
  }
  return (
    <AuthShell title={challenge.emailed ? 'Check your email' : 'Enter your code'} about={`${challenge.emailed ? `We sent a 6-digit code to ${challenge.sentTo}. It` : 'Enter the 6-digit code. It'} works for ${challenge.minutes} minutes.`}>
      {!challenge.emailed && <div className="mb-4"><Note kind="warning">The email could not be sent. During development, the code is shown in the API window.</Note></div>}
      <PageForm full submitLabel="Sign in" submit={verify} fields={[{ name: 'code', label: 'Code', required: true, autoComplete: 'one-time-code', placeholder: '6 digits' }]} />
      {message && <p className="mt-3 text-sm" role="status">{message}</p>}
      <div className="mt-5 flex justify-between text-sm">
        <button type="button" className="link" onClick={back}>Use another account</button>
        <button type="button" className="link disabled:text-slate-400 disabled:no-underline" disabled={wait > 0} onClick={resend}>{wait > 0 ? `New code in ${wait}s` : 'Send a new code'}</button>
      </div>
    </AuthShell>
  )
}

export function Login() {
  const { signedIn, isPending } = useMe()
  const [challenge, setChallenge] = useState(null)
  if (isPending) return <Loading />
  if (signedIn) return <Navigate to="/" replace />
  if (challenge) return <Code challenge={challenge} back={() => setChallenge(null)} />
  return (
    <AuthShell title="Super Admin sign in" about="Enter your password. Then we email you a code.">
      <PageForm full submitLabel="Continue" submit={async (v) => setChallenge(await post('/auth/login', v))} fields={[
        { name: 'email', label: 'Email', type: 'email', required: true, autoComplete: 'username' },
        { name: 'password', label: 'Password', type: 'password', required: true, autoComplete: 'current-password' },
      ]} />
      <Link to="/forgot" className="link mt-5 inline-block text-sm">Forgot password?</Link>
    </AuthShell>
  )
}

export function Forgot() {
  const [message, setMessage] = useState(null)
  return (
    <AuthShell title="Reset your password" about="We will email you a link to set a new one.">
      {message ? <Note>{message}</Note> : <PageForm full submitLabel="Send link" submit={async (v) => setMessage((await post('/auth/forgot', v)).message)} fields={[{ name: 'email', label: 'Email', type: 'email', required: true, autoComplete: 'username' }]} />}
      <Link to="/login" className="link mt-5 inline-block text-sm">Back to sign in</Link>
    </AuthShell>
  )
}

export function SetPassword() {
  const { token } = useParams()
  const [done, setDone] = useState(null)
  const { data, error } = useQuery({ queryKey: [`/auth/invite/${token}`], retry: false, staleTime: Infinity })
  if (done) return <AuthShell title="Password saved" about={done.kind === 'school' ? 'Your School Admin account is active.' : 'You can sign in now.'}>{done.kind === 'school' ? <a href={done.signIn} className="link text-sm">Go to School Admin sign in</a> : <Link to="/login" className="link text-sm">Go to sign in</Link>}</AuthShell>
  if (error) return <AuthShell title="This link does not work" about={error.message}><Link to="/login" className="link text-sm">Go to sign in</Link></AuthShell>
  if (!data) return <Loading />
  const save = async ({ password, again }) => {
    if (password !== again) throw new Error('The two passwords are not the same')
    setDone(await post(`/auth/invite/${token}`, { password }))
  }
  return (
    <AuthShell title="Set your password" about={`${data.name}, this is for ${data.email} at ${data.school ?? data.platformName}.`}>
      <PageForm full submitLabel="Save password" submit={save} fields={[
        { name: 'password', label: 'New password', type: 'password', required: true, autoComplete: 'new-password', hint: `At least ${data.minPassword} characters, with letters and a number.` },
        { name: 'again', label: 'Repeat password', type: 'password', required: true, autoComplete: 'new-password' },
      ]} />
    </AuthShell>
  )
}
