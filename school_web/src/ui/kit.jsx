import { useEffect, useId, useState } from 'react'
import { Eye, EyeOff, GraduationCap, LoaderCircle, TriangleAlert } from 'lucide-react'
import { useBranding } from '../lib/me.js'

const LOOKS = { primary: 'bg-brand text-brand-ink hover:opacity-90', plain: 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50' }
export const Button = ({ look = 'plain', busy, className = '', children, ...rest }) => (
  <button type="button" className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium whitespace-nowrap disabled:opacity-50 ${LOOKS[look]} ${className}`} disabled={busy} {...rest}>{busy && <LoaderCircle size={16} className="animate-spin" />}{children}</button>
)
export const Page = ({ title, children }) => <div className="space-y-5"><h1 className="text-xl font-semibold break-words">{title}</h1>{children}</div>
export const Card = ({ title, children }) => (
  <section className="card min-w-0">
    {title && <h2 className="border-b border-slate-100 px-4 py-3 font-semibold">{title}</h2>}
    <div className="p-4">{children}</div>
  </section>
)
export const Loading = () => <div className="flex justify-center py-12 text-slate-400" role="status" aria-label="Loading"><LoaderCircle className="animate-spin" /></div>
export const Problem = ({ message, retry }) => (
  <div className="flex flex-col items-center gap-3 px-4 py-10 text-center text-sm text-slate-600" role="alert"><TriangleAlert className="text-amber-500" aria-hidden />{message}{retry && <Button onClick={() => retry()}>Try again</Button>}</div>
)
const NOTES = { info: 'border-blue-200 bg-blue-50 text-blue-900', warning: 'border-amber-200 bg-amber-50 text-amber-900' }
export const Note = ({ kind = 'info', children }) => <div role="status" className={`rounded-lg border px-4 py-3 text-sm ${NOTES[kind]}`}>{children}</div>

function PasswordInput(props) {
  const [show, setShow] = useState(false)
  return (
    <div className="relative">
      <input {...props} type={show ? 'text' : 'password'} className="input pr-10" />
      <button
        type="button"
        onClick={() => setShow((v) => !v)}
        aria-label={show ? 'Hide password' : 'Show password'}
        aria-pressed={show}
        className="absolute inset-y-0 right-0 flex items-center rounded-r-lg px-3 text-slate-400 hover:text-slate-600"
      >
        {show ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
      </button>
    </div>
  )
}

/** A small form. fields: [{ name, label, type, hint, autoComplete, placeholder }]. All are required. */
export function Form({ fields, submit, submitLabel, full }) {
  const id = useId()
  const [state, setState] = useState({})
  const send = async (e) => {
    e.preventDefault()
    const form = e.currentTarget
    setState({ busy: true })
    try {
      await submit(Object.fromEntries(new FormData(form)))
      setState({})
    } catch (err) {
      setState({ error: err.message, field: err.field })
    }
  }
  return (
    <form onSubmit={send} className="space-y-4">
      {fields.map(({ name, label, hint, type = 'text', ...rest }) => {
        const inputProps = { id: id + name, name, required: true, 'aria-invalid': state.field === name, 'aria-describedby': hint && `${id}${name}-h`, ...rest }
        return (
          <div key={name}>
            <label htmlFor={id + name} className="mb-1 block text-sm font-medium text-slate-700">{label}</label>
            {type === 'password' ? <PasswordInput {...inputProps} /> : <input {...inputProps} type={type} className="input" />}
            {hint && <p id={`${id}${name}-h`} className="mt-1 text-xs text-slate-500">{hint}</p>}
          </div>
        )
      })}
      {state.error && <p role="alert" className="text-sm text-red-700">{state.error}</p>}
      <Button type="submit" look="primary" busy={state.busy} className={full ? 'w-full' : ''}>{submitLabel}</Button>
    </form>
  )
}

export function AuthShell({ title, about, children }) {
  const platform = useBranding()
  useEffect(() => { document.title = `${title} | ${platform}` }, [title, platform])
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center p-4">
      <div className="card w-full max-w-sm p-6 shadow-sm sm:p-8">
        <p className="mb-5 flex items-center gap-2.5 text-sm font-semibold text-slate-900"><span className="rounded-xl bg-brand p-2.5 text-brand-ink"><GraduationCap size={24} aria-hidden /></span>{platform}</p>
        <h1 className="text-xl font-semibold">{title}</h1>
        {about && <p className="mt-1 mb-5 text-sm break-words text-slate-500">{about}</p>}
        {children}
      </div>
    </main>
  )
}
