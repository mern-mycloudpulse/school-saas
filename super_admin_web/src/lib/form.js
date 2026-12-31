import { dateInput, dateTimeInput } from './format.js'

const visible = (fields, values) => fields.filter((f) => !f.show || f.show(values))
/** Turns saved data into what the boxes show: paise to rupees, dates to India time. */
export function toForm(fields, initial = {}) {
  const out = { ...initial }
  for (const f of fields) {
    const v = out[f.name] ?? f.value
    if (f.type === 'money') out[f.name] = v === undefined || v === null ? '' : v / 100
    else if (f.type === 'date') out[f.name] = v ? (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : dateInput(v)) : ''
    else if (f.type === 'datetime') out[f.name] = dateTimeInput(v)
    else if (['many', 'checks', 'rows'].includes(f.type)) out[f.name] = v ?? []
    else if (f.type === 'lines') out[f.name] = v ?? [{ description: '', amount: '' }]
    else if (f.type === 'checkbox') out[f.name] = Boolean(v)
    else out[f.name] = v ?? ''
  }
  return out
}
const paise = (v) => Math.round(Number(v) * 100)
/** Turns the boxes back into what the API expects. Empty boxes become null. */
export function fromForm(fields, values) {
  const out = {}
  for (const f of visible(fields, values)) {
    const v = values[f.name]
    if (f.type === 'money') out[f.name] = v === '' ? 0 : paise(v)
    else if (f.type === 'number') out[f.name] = v === '' ? undefined : Number(v)
    else if (f.type === 'date') out[f.name] = v ? `${v}T${f.endOfDay ? '23:59:59' : '00:00:00'}+05:30` : null
    else if (f.type === 'datetime') out[f.name] = v ? `${v}:00+05:30` : null
    else if (f.type === 'lines') out[f.name] = v.map((l) => ({ description: l.description, amount: paise(l.amount) }))
    else out[f.name] = v === '' ? (f.required ? '' : null) : v
  }
  return out
}
export { visible }
