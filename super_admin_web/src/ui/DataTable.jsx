import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, Download, Search } from 'lucide-react'
import { getFile } from '../lib/api.js'
import { useMe } from '../lib/me.js'
import { words } from '../lib/format.js'
import { Button, Empty, Loading, Menu, Problem } from './kit.jsx'

const SIZE = 20
/** Filters live in the address, so a filtered list can be bookmarked and Back works. */
function useTableParams(local) {
  const [search, setSearch] = useSearchParams()
  const [own, setOwn] = useState({})
  const params = local ? own : Object.fromEntries(search)
  const update = (next) => {
    const all = Object.fromEntries(Object.entries({ ...params, page: '', ...next }).filter(([, v]) => v))
    if (local) setOwn(all)
    else setSearch(all, { replace: true })
  }
  return [params, update]
}

export const Rows = ({ columns, rows, rowKey = (r) => r.id, link, actions, sort, onSort, empty }) => {
  const navigate = useNavigate()
  if (!rows.length) return <Empty>{empty}</Empty>
  const cols = columns.filter(Boolean)
  return (
    <div className="relative overflow-x-auto">
      <table className="stack w-full text-sm">
        <thead className="border-b border-slate-200 text-left text-xs text-slate-500">
          <tr>
            {cols.map((c) => {
              const dir = !c.sort || !sort ? undefined : sort === c.sort ? 'ascending' : sort === `-${c.sort}` ? 'descending' : undefined
              return (
                <th key={c.label} scope="col" aria-sort={dir} className={`px-3 py-2.5 font-medium first:pl-4 whitespace-nowrap ${c.right ? 'text-right' : ''}`}>
                  {c.sort && onSort ? <button type="button" className="inline-flex items-center gap-1 hover:text-slate-900" onClick={() => onSort(dir === 'ascending' ? `-${c.sort}` : c.sort)}>{c.label}{dir === 'ascending' && <ArrowUp size={12} />}{dir === 'descending' && <ArrowDown size={12} />}</button> : c.label}
                </th>
              )
            })}
            {actions && <th className="w-10"><span className="sr-only">Actions</span></th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((r, i) => {
            const to = link?.(r)
            return (
              <tr key={rowKey(r) ?? i} className={to ? 'cursor-pointer hover:bg-slate-50' : ''} onClick={to ? (e) => { if (!e.target.closest('a,button,input') && !String(window.getSelection())) navigate(to) } : undefined}>
                {cols.map((c) => <td key={c.label} data-label={c.label} className={`px-3 py-3 align-top first:pl-4 ${c.right ? 'text-right tabular-nums' : ''} ${c.wrap ? 'md:min-w-36' : 'whitespace-nowrap'}`}>{c.render ? c.render(r) : r[c.key] ?? '–'}</td>)}
                {actions && <td data-label="Actions" className="px-2 py-2 text-right"><Menu items={actions(r)} /></td>}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/**
 * List screen with search, filters, sorting, pages and download.
 * filters: [{ name, label, options: [value | [value, label]] }]
 */
export default function DataTable({ url, params: fixed, columns, filters = [], search, exportable, local, header, extra, ...rows }) {
  const [params, update] = useTableParams(local)
  const { can } = useMe()
  const [text, setText] = useState(params.q ?? '')
  const page = Number(params.page) || 1
  const query = { ...params, ...fixed, page, size: SIZE }
  const { data, error, refetch, isFetching } = useQuery({ queryKey: [url, query], placeholderData: keepPreviousData })
  useEffect(() => {
    if (text === (params.q ?? '')) return
    const t = setTimeout(() => update({ q: text }), 350)
    return () => clearTimeout(t)
  })
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / SIZE))
  const filtered = Object.keys(params).some((k) => !['page', 'sort'].includes(k))
  return (
    <div className="space-y-4">
      {extra && data && extra(data)}
      <section className="card">
        {(search || filters.length > 0 || exportable || header) && (
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-3">
            {search && <label className="relative min-w-52 flex-1 sm:max-w-xs"><span className="sr-only">Search</span><Search size={16} className="absolute top-2.5 left-3 text-slate-400" aria-hidden /><input type="search" className="input pl-9" placeholder={search} value={text} onChange={(e) => setText(e.target.value)} /></label>}
            {filters.filter(Boolean).map((f) =>
              f.type === 'date' ? <label key={f.name} className="flex items-center gap-1.5 text-xs text-slate-500">{f.label}<input type="date" className="input w-auto" value={params[f.name] ?? ''} onChange={(e) => update({ [f.name]: e.target.value })} /></label> : (
                <select key={f.name} aria-label={f.label} className="input w-auto max-w-48" value={params[f.name] ?? ''} onChange={(e) => update({ [f.name]: e.target.value })}>
                  <option value="">{f.label}: {f.any ?? 'all'}</option>
                  {/* A link may carry a value that is not in the list, such as several statuses. */}
                  {params[f.name] && !f.options.some((o) => [o].flat()[0] === params[f.name]) && <option value={params[f.name]}>{params[f.name].split(',').map(words).join(', ')}</option>}
                  {f.options.map((o) => { const [v, l] = [o].flat(); return <option key={v} value={v}>{l ?? words(v)}</option> })}
                </select>
              ))}
            {filtered && <Button small look="quiet" onClick={() => { setText(''); update(Object.fromEntries(Object.keys(params).map((k) => [k, '']))) }}>Clear</Button>}
            <div className="ml-auto flex gap-2">{header}{exportable && can('reports.export', 'billing.manage') && <Button small icon={Download} onClick={() => getFile(url, { params: { ...params, ...fixed, page: undefined, format: 'csv' } })}>Download</Button>}</div>
          </div>
        )}
        {error && !data ? <Problem error={error} retry={refetch} /> : !data ? <Loading /> : (
          <div className={isFetching ? 'opacity-70' : ''}>
            <Rows columns={columns} rows={data.rows} sort={params.sort} onSort={(sort) => update({ sort })} {...rows} empty={filtered ? 'Nothing matches these filters' : rows.empty} />
          </div>
        )}
        {data && data.total > SIZE && (
          <div className="flex items-center justify-between gap-2 border-t border-slate-100 px-4 py-3 text-sm text-slate-500">
            <span>{(page - 1) * SIZE + 1} to {Math.min(page * SIZE, data.total)} of {data.total}</span>
            <div className="flex gap-2"><Button small disabled={page <= 1} onClick={() => update({ page: String(page - 1) })}>Previous</Button><Button small disabled={page >= pages} onClick={() => update({ page: String(page + 1) })}>Next</Button></div>
          </div>
        )}
      </section>
    </div>
  )
}
