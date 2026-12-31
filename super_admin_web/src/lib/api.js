import axios from 'axios'
import { QueryClient } from '@tanstack/react-query'
import { openDialog, openForm, toast } from './overlay.js'

// While developing, Vite passes /api on to VITE_API_URL. A built website calls that address itself.
const API = import.meta.env.DEV ? '' : (import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '')
export const http = axios.create({ baseURL: `${API}/api`, withCredentials: true })

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      queryFn: ({ queryKey }) => http.get(queryKey[0], { params: queryKey[1] }).then((r) => r.data),
      staleTime: 15_000,
      refetchOnWindowFocus: false,
      retry: (n, e) => n < 1 && (e.status ?? 500) >= 500,
    },
  },
})

let asking = null
http.interceptors.response.use(undefined, async (error) => {
  const res = error.response
  let data = res?.data
  if (data instanceof Blob) data = await data.text().then(JSON.parse).catch(() => ({}))
  // Sensitive actions need the password again. After that the same request is sent once more.
  if (data?.code === 'REAUTH' && !error.config.retried) {
    asking ??= openDialog({ kind: 'reauth' }).finally(() => { asking = null })
    if (await asking) return http({ ...error.config, retried: true })
    throw Object.assign(new Error('Cancelled'), { silent: true, status: 403 })
  }
  if (res?.status === 401 && !error.config.url.startsWith('/auth/')) queryClient.setQueryData(['/auth/me'], null)
  throw Object.assign(new Error(data?.message ?? (res && res.status < 500 ? 'Something went wrong' : 'The server is not answering. Please try again.')), { status: res?.status, field: data?.field })
})

/** Tells the person what happened, including when a second person must approve first. */
export function announce(out, done = 'Saved') {
  if (out?.approved === false) toast('Sent for approval. Nothing changes until someone approves it.', 'info')
  else if (done) toast(out?.message ?? done)
  queryClient.invalidateQueries()
  return out
}
/** Sends a change that needs no form. */
export async function run(method, url, data, done) {
  try {
    return announce((await http[method](url, ...(method === 'delete' ? [] : [data ?? {}]))).data, done)
  } catch (e) {
    if (!e.silent) toast(e.message, 'error')
  }
}
/** Opens a form that sends its values to the API. */
export const act = ({ url, method = 'post', extra, map = (v) => v, done, after, ...form }) =>
  openForm({
    ...form,
    submit: async (values) => {
      const { data } = await http[method](url, { ...map(values), ...extra })
      announce(data, done)
      after?.(data)
      return data
    },
  })
export const REASON = { name: 'reason', label: 'Reason', type: 'textarea', required: true, hint: 'At least 5 characters. This is kept in the audit log.' }

export const uploadFile = (url, file, params) =>
  http.post(url, file, { params: { ...params, name: file.name }, headers: { 'Content-Type': file.type || 'application/octet-stream' } })

/** Downloads or opens a file. It goes through the same checks as every other request. */
export async function getFile(url, { params, name, open } = {}) {
  // A tab opened after waiting is blocked by browsers, so it is opened first.
  const tab = open ? window.open('', '_blank') : null
  try {
    const res = await http.get(url, { params, responseType: 'blob' })
    const link = URL.createObjectURL(res.data)
    if (tab) tab.location = link
    else {
      const a = document.createElement('a')
      a.href = link
      a.download = name ?? res.headers['content-disposition']?.match(/filename="?([^";]+)/)?.[1] ?? 'download'
      a.click()
    }
    setTimeout(() => URL.revokeObjectURL(link), 60_000)
  } catch (e) {
    tab?.close()
    if (!e.silent) toast(e.message, 'error')
  }
}
