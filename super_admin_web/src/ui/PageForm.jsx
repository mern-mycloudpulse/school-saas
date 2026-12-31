import { useState } from 'react'
import { fromForm, toForm, visible } from '../lib/form.js'
import { Button } from './kit.jsx'
import { Field } from './fields.jsx'

/** A form that sits on the page. sections: [{ title, fields }] or just fields. */
export default function PageForm({ fields, sections = [{ fields }], initial, submit, submitLabel = 'Save', full, disabled, children }) {
  const all = sections.flatMap((s) => s.fields)
  const [values, setValues] = useState(() => toForm(all, initial))
  const [state, setState] = useState({})
  const set = (name, v) => setValues((old) => ({ ...old, [name]: v }))
  const send = async (e) => {
    e.preventDefault()
    setState({ busy: true })
    try {
      await submit(fromForm(all, values))
      setState({})
    } catch (err) {
      setState(err.silent ? {} : { error: err.message, field: err.field?.split('.').at(-1) })
    }
  }
  return (
    <form onSubmit={send} className="space-y-6">
      <fieldset disabled={disabled} className="space-y-6">
        {sections.map((s) => (
          <div key={s.title ?? 'one'}>
            {s.title && <h2 className="mb-3 font-semibold">{s.title}</h2>}
            <div className="grid gap-4 sm:grid-cols-2">{visible(s.fields, values).map((f) => <Field key={f.name} field={f} values={values} set={set} invalid={state.field === f.name} />)}</div>
          </div>
        ))}
      </fieldset>
      {children}
      {state.error && <p role="alert" className="text-sm text-red-700">{state.error}</p>}
      {!disabled && <Button type="submit" look="primary" busy={state.busy} className={full ? 'w-full' : ''}>{submitLabel}</Button>}
    </form>
  )
}
