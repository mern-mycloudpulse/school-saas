import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Eye, EyeOff, X } from 'lucide-react'
import { words } from '../lib/format.js'

const asOption = (o) => (typeof o === 'object' ? o : { value: o, label: words(o) })
/** options can be a list, or { url, map } to read them from the API. */
function useOptions(options, values) {
  const given = typeof options === 'function' ? options(values) : options
  const remote = given && !Array.isArray(given) ? given : null
  const { data, isPending } = useQuery({ queryKey: [remote?.url], enabled: Boolean(remote) })
  if (!remote) return { list: (given ?? []).map(asOption) }
  return { list: data ? remote.map(data).map(asOption) : [], loading: isPending }
}

/** Search box for long lists. Used for choosing one or many. */
function Picker({ id, list, value, onChange, many, loading, invalid }) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const chosen = many ? value ?? [] : value ? [value] : []
  const match = list.filter((o) => !chosen.includes(o.value) && o.label.toLowerCase().includes(q.toLowerCase())).slice(0, 50)
  const pick = (v) => { onChange(many ? [...chosen, v] : v); setQ(''); if (!many) setOpen(false) }
  return (
    <div className="relative" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false) }}>
      {chosen.length > 0 && (
        <div className="mb-1.5 flex flex-wrap gap-1.5">
          {chosen.map((v) => { const label = list.find((o) => o.value === v)?.label ?? (loading ? '…' : v); return <span key={v} className="inline-flex items-center gap-1 rounded-md bg-brand-soft px-2 py-1 text-xs text-slate-800">{label}<button type="button" aria-label={`Remove ${label}`} onClick={() => onChange(many ? chosen.filter((x) => x !== v) : '')}><X size={13} /></button></span> })}
        </div>
      )}
      {(many || !chosen.length) && <input id={id} className="input" aria-invalid={invalid} autoComplete="off" placeholder={loading ? 'Loading…' : 'Type to search'} value={q} onFocus={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setOpen(true) }} onKeyDown={(e) => { if (e.key === 'Enter' && open) { e.preventDefault(); if (match[0]) pick(match[0].value) } }} />}
      {open && (many || !chosen.length) && (
        <div className="absolute z-30 mt-1 max-h-56 w-full overflow-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
          {match.map((o) => <button key={o.value} type="button" className="block w-full px-3 py-2 text-left text-sm hover:bg-slate-50" onClick={() => pick(o.value)}>{o.label}</button>)}
          {!match.length && <p className="px-3 py-2 text-sm text-slate-500">{loading ? 'Loading…' : 'No match'}</p>}
        </div>
      )}
    </div>
  )
}

/** A small table the person can add rows to. columns: [{ name, label, type, options, optional, value }] */
function RowsInput({ columns, value, onChange, add }) {
  const rows = value ?? []
  const change = (i, name, v) => onChange(rows.map((x, n) => (n === i ? { ...x, [name]: v } : x)))
  const box = (c, row, i) => {
    const common = { 'aria-label': `${c.label}, row ${i + 1}`, className: 'input', required: !c.optional, value: row[c.name] ?? '', onChange: (e) => change(i, c.name, e.target.value) }
    if (c.type === 'checkbox') return <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-(--brand)" checked={Boolean(row[c.name])} onChange={(e) => change(i, c.name, e.target.checked)} />{c.label}</label>
    if (c.type === 'select') return <select {...common}><option value="">Choose…</option>{c.options.map(asOption).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
    return <input {...common} type={c.type ?? 'text'} min={c.min} max={c.max} step={c.step} autoComplete="off" />
  }
  return (
    <div className="space-y-3">
      {rows.map((row, i) => (
        <div key={i} className="flex items-start gap-2 rounded-lg border border-slate-200 p-3">
          <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-2">{columns.map((c) => <div key={c.name} className="min-w-0">{c.type !== 'checkbox' && <span className="mb-1 block text-xs text-slate-500" aria-hidden>{c.label}</span>}{box(c, row, i)}</div>)}</div>
          <button type="button" aria-label={`Remove row ${i + 1}`} className="rounded p-1 text-slate-500 hover:bg-slate-100" onClick={() => onChange(rows.filter((_, n) => n !== i))}><X size={16} /></button>
        </div>
      ))}
      <button type="button" className="link text-sm" onClick={() => onChange([...rows, Object.fromEntries(columns.map((c) => [c.name, c.value ?? (c.type === 'checkbox' ? false : '')]))])}>{add}</button>
    </div>
  )
}

export function Field({ field, values, set, invalid }) {
  const id = useId()
  const [show, setShow] = useState(false)
  const { name, label, type = 'text', required, hint, placeholder, half, min, max } = field
  const { list, loading } = useOptions(field.options, values)
  const value = values[name]
  const change = (v) => set(name, v)
  const common = { id, required, placeholder, className: 'input', 'aria-invalid': invalid, 'aria-describedby': hint ? `${id}-h` : undefined }
  let input
  if (type === 'textarea') input = <textarea {...common} rows={field.rows ?? 3} value={value ?? ''} onChange={(e) => change(e.target.value)} />
  else if (type === 'select') input = <select {...common} value={value ?? ''} onChange={(e) => change(e.target.value)}><option value="">{loading ? 'Loading…' : field.none ?? 'Choose…'}</option>{list.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
  else if (type === 'search' || type === 'many') input = <Picker id={id} list={list} loading={loading} value={value} onChange={change} many={type === 'many'} invalid={invalid} />
  else if (type === 'rows') input = <RowsInput columns={field.columns} value={value} onChange={change} add={field.add} />
  else if (type === 'checks')
    input = <div className="flex flex-wrap gap-x-5 gap-y-2 pt-1">{list.map((o) => <label key={o.value} className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-(--brand)" checked={(value ?? []).includes(o.value)} onChange={(e) => change(e.target.checked ? [...(value ?? []), o.value] : value.filter((x) => x !== o.value))} />{o.label}</label>)}</div>
  else if (type === 'checkbox')
    return <div className={half ? '' : 'sm:col-span-2'}><label className="flex items-start gap-2 text-sm text-slate-800"><input type="checkbox" className="mt-0.5 size-4 accent-(--brand)" checked={Boolean(value)} required={required} onChange={(e) => change(e.target.checked)} />{label}</label>{hint && <p className="mt-1 ml-6 text-xs text-slate-500">{hint}</p>}</div>
  else if (type === 'file') input = <input {...common} type="file" accept=".pdf,.png,.jpg,.jpeg" onChange={(e) => change(e.target.files[0])} />
  else if (type === 'lines')
    input = (
      <div className="space-y-2">
        {(value ?? []).map((l, i) => (
          <div key={i} className="flex gap-2">
            <input className="input" required placeholder="Description" aria-label={`Line ${i + 1} description`} value={l.description} onChange={(e) => change(value.map((x, n) => (n === i ? { ...x, description: e.target.value } : x)))} />
            <input className="input max-w-32" required type="number" min="0.01" step="0.01" placeholder="₹" aria-label={`Line ${i + 1} amount in rupees`} value={l.amount} onChange={(e) => change(value.map((x, n) => (n === i ? { ...x, amount: e.target.value } : x)))} />
            {value.length > 1 && <button type="button" aria-label="Remove line" onClick={() => change(value.filter((_, n) => n !== i))}><X size={16} /></button>}
          </div>
        ))}
        <button type="button" className="link text-sm" onClick={() => change([...(value ?? []), { description: '', amount: '' }])}>Add line</button>
      </div>
    )
  else {
    const isPassword = type === 'password'
    const kind = isPassword ? (show ? 'text' : 'password') : ({ money: 'number', datetime: 'datetime-local' }[type] ?? type)
    input = (
      <div className="relative">
        {type === 'money' && <span className="absolute inset-y-0 left-3 flex items-center text-sm text-slate-500">₹</span>}
        <input {...common} className={`input ${type === 'money' ? 'pl-7' : ''} ${isPassword ? 'pr-10' : ''} ${type === 'color' ? 'h-10 max-w-20 p-1' : ''}`} type={kind} min={min ?? (kind === 'number' ? 0 : undefined)} max={max} step={type === 'money' ? '0.01' : undefined} autoComplete={field.autoComplete ?? 'off'} value={value ?? ''} onChange={(e) => change(e.target.value)} />
        {isPassword && (
          <button
            type="button"
            onClick={() => setShow((v) => !v)}
            aria-label={show ? 'Hide password' : 'Show password'}
            aria-pressed={show}
            className="absolute inset-y-0 right-0 flex items-center rounded-r-lg px-3 text-slate-400 hover:text-slate-600 disabled:pointer-events-none disabled:opacity-50"
          >
            {show ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
          </button>
        )}
      </div>
    )
  }
  return (
    <div className={half ? '' : 'sm:col-span-2'}>
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-slate-700">{label}{required && <span className="text-red-600" aria-hidden> *</span>}</label>
      {input}
      {hint && <p id={`${id}-h`} className="mt-1 text-xs text-slate-500">{typeof hint === 'function' ? hint(values) : hint}</p>}
    </div>
  )
}
