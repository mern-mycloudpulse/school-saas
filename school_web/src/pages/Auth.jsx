import { useEffect, useState } from 'react'
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { post, queryClient } from '../lib/api.js'
import { newPassword } from '../lib/fields.js'
import { useMe } from '../lib/me.js'
import { AuthShell, Form, Loading, Note } from '../ui/kit.jsx'

const email = { name: 'email', label: 'Email', type: 'email', autoComplete: 'username' }
const signIn = <Link to="/login" className="link mt-5 inline-block text-sm">Go to sign in</Link>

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
    queryClient.removeQueries({ queryKey: ['/auth/me'] })
    navigate(from ?? '/', { replace: true })
  }
  const resend = async () => {
    try {
      const { emailed } = await post('/auth/resend', { challengeId: challenge.challengeId })
      setWait(30)
      setMessage(emailed || !challenge.emailed ? 'We made a new code. Only the newest code works.' : 'The email could not be sent. Please try again.')
    } catch (e) { setMessage(e.message) }
  }
  return (
    <AuthShell title={challenge.emailed ? 'Check your email' : 'Enter your code'} about={`${challenge.emailed ? `We sent a 6-digit code to ${challenge.sentTo}. It` : 'Enter the 6-digit code. It'} works for ${challenge.minutes} minutes.`}>
      {!challenge.emailed && <div className="mb-4"><Note kind="warning">The email could not be sent. During development, the code is shown in the API window.</Note></div>}
      <Form full submitLabel="Sign in" submit={verify} fields={[{ name: 'code', label: 'Code', autoComplete: 'one-time-code', inputMode: 'numeric', maxLength: 6, placeholder: '6 digits', autoFocus: true }]} />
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
  const from = useLocation().state?.from
  const [challenge, setChallenge] = useState(null)
  if (isPending) return <Loading />
  if (signedIn) return <Navigate to={from ?? '/'} replace />
  if (challenge) return <Code challenge={challenge} back={() => setChallenge(null)} />
  return (
    <AuthShell title="School Admin sign in" about="Enter your password. Then we email you a code.">
      <Form full submitLabel="Continue" submit={async (v) => setChallenge(await post('/auth/login', v))} fields={[email, { name: 'password', label: 'Password', type: 'password', autoComplete: 'current-password' }]} />
      <Link to="/forgot" className="link mt-5 inline-block text-sm">Forgot password?</Link>
    </AuthShell>
  )
}

export function Forgot() {
  const [message, setMessage] = useState(null)
  return (
    <AuthShell title="Reset your password" about="We will email you a link to set a new one.">
      {message ? <Note>{message}</Note> : <Form full submitLabel="Send link" submit={async (v) => setMessage((await post('/auth/forgot', v)).message)} fields={[email]} />}
      <Link to="/login" className="link mt-5 inline-block text-sm">Back to sign in</Link>
    </AuthShell>
  )
}

export function SetPassword() {
  const { token } = useParams()
  const [done, setDone] = useState(false)
  const { data, error } = useQuery({ queryKey: [`/auth/invite/${token}`], retry: false, staleTime: Infinity })
  if (done) return <AuthShell title="Password saved" about="You can now sign in with your new password.">{signIn}</AuthShell>
  if (error) return <AuthShell title="This link does not work" about={error.message}>{signIn}</AuthShell>
  if (!data) return <Loading />
  const save = async ({ password, again }) => {
    if (password !== again) throw new Error('The two passwords are not the same')
    await post(`/auth/invite/${token}`, { password })
    // Setting a password ends every open session.
    queryClient.setQueryData(['/auth/me'], null)
    setDone(true)
  }
  return (
    <AuthShell title="Set your password" about={`${data.name}, this is for ${data.email} at ${data.school}.`}>
      <Form full submitLabel="Save password" submit={save} fields={newPassword(`At least ${data.minPassword} characters, with letters and a number.`)} />
    </AuthShell>
  )
}
