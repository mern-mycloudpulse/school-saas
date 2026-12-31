import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { CircleCheck, Info, TriangleAlert, X } from 'lucide-react'
import { closeDialog, closeToast, snapshot, subscribe } from '../lib/overlay.js'
import { fromForm, toForm, visible } from '../lib/form.js'
import { http } from '../lib/api.js'
import { Button } from './kit.jsx'
import { Field } from './fields.jsx'

function Shell({ dialog, children, wide }) {
  const ref = useRef(null)
  useEffect(() => { if (!ref.current.open) ref.current.showModal() }, [])
  return (
    <dialog ref={ref} aria-label={dialog.title} className={`w-[calc(100%-1.5rem)] rounded-xl bg-white p-0 text-slate-700 shadow-xl ${wide ? 'max-w-3xl' : 'max-w-lg'}`} onCancel={(e) => { if (e.target === ref.current) { e.preventDefault(); closeDialog(dialog.id) } }}>
      <div className="flex max-h-[90dvh] flex-col">
        <header className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <h2 className="text-base font-semibold">{dialog.title}</h2>
          <button type="button" aria-label="Close" className="rounded p-1 text-slate-500 hover:bg-slate-100" onClick={() => closeDialog(dialog.id)}><X size={18} /></button>
        </header>
        {children}
      </div>
    </dialog>
  )
}

function FormDialog({ dialog }) {
  const { fields = [], text, submitLabel = 'Save', danger, wide, submit } = dialog
  const [values, setValues] = useState(() => toForm(fields, dialog.initial))
  const [state, setState] = useState({})
  const set = (name, v) => setValues((old) => ({ ...old, [name]: v }))
  const send = async (e) => {
    e.preventDefault()
    const missing = visible(fields, values).find((f) => f.required && ['search', 'many', 'checks', 'rows'].includes(f.type) && !values[f.name]?.length)
    if (missing) return setState({ error: `Choose: ${missing.label}`, field: missing.name })
    setState({ busy: true })
    try {
      closeDialog(dialog.id, (await submit(fromForm(fields, values))) ?? true)
    } catch (err) {
      setState(err.silent ? {} : { error: err.message, field: err.field })
    }
  }
  return (
    <Shell dialog={dialog} wide={wide}>
      <form onSubmit={send} className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {text && <div className="text-sm">{text}</div>}
          <div className="grid gap-4 sm:grid-cols-2">{visible(fields, values).map((f) => <Field key={f.name} field={f} values={values} set={set} invalid={state.field === f.name} />)}</div>
        </div>
        <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 px-5 py-3">
          {state.error && <p role="alert" className="mr-auto text-sm text-red-700">{state.error}</p>}
          <Button onClick={() => closeDialog(dialog.id)}>Cancel</Button>
          <Button type="submit" look={danger ? 'danger' : 'primary'} busy={state.busy}>{submitLabel}</Button>
        </footer>
      </form>
    </Shell>
  )
}
const reauth = {
  title: 'Enter your password again', text: 'This action is sensitive, so we check that it is really you.', submitLabel: 'Continue',
  fields: [{ name: 'password', label: 'Password', type: 'password', required: true, autoComplete: 'current-password' }],
  submit: (v) => http.post('/auth/reauth', v).then(() => true),
}

const ICONS = { success: [CircleCheck, 'text-green-600'], error: [TriangleAlert, 'text-red-600'], info: [Info, 'text-blue-600'] }
export default function Overlays() {
  const { dialogs, toasts } = useSyncExternalStore(subscribe, snapshot)
  const box = useRef(null)
  // Messages use the top layer, so they also show above an open dialog.
  useEffect(() => {
    const el = box.current
    if (!toasts.length) { if (el.matches(':popover-open')) el.hidePopover(); return }
    if (el.matches(':popover-open')) el.hidePopover()
    el.showPopover()
  }, [toasts, dialogs.length])
  return (
    <>
      {dialogs.map((d) =>
        d.kind === 'view' ? <Shell key={d.id} dialog={d} wide={d.wide}><div className="overflow-y-auto px-5 py-4 text-sm">{d.content}</div></Shell>
          : <FormDialog key={d.id} dialog={d.kind === 'reauth' ? { ...reauth, id: d.id } : d} />)}
      <div ref={box} popover="manual" aria-live="polite" className="no-print fixed inset-auto right-3 bottom-3 m-0 w-80 max-w-[calc(100%-1.5rem)] space-y-2 border-0 bg-transparent p-0">
        {toasts.map((t) => {
          const [Icon, color] = ICONS[t.kind]
          return <div key={t.id} className="flex items-start gap-2 rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-800 shadow-lg"><Icon size={18} className={`mt-0.5 shrink-0 ${color}`} aria-hidden /><span className="min-w-0 flex-1 break-words">{t.message}</span><button type="button" aria-label="Dismiss" onClick={() => closeToast(t.id)}><X size={15} /></button></div>
        })}
      </div>
    </>
  )
}
