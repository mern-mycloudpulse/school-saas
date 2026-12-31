import axios from 'axios'
import { QueryClient } from '@tanstack/react-query'

// While developing, Vite passes /api on to VITE_API_URL. A built website calls that address itself.
const API = import.meta.env.DEV ? '' : (import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '')
export const http = axios.create({ baseURL: `${API}/api/school`, withCredentials: true })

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

// Pages where a 401 means a wrong password or code, not an ended session.
const PUBLIC = ['/auth/login', '/auth/verify', '/auth/me']
http.interceptors.response.use(undefined, (error) => {
  const res = error.response
  if (res?.status === 401 && !PUBLIC.includes(error.config.url)) queryClient.setQueryData(['/auth/me'], null)
  throw Object.assign(new Error(res?.data?.message ?? 'The server is not answering. Please try again.'), { status: res?.status, field: res?.data?.field })
})

export const post = (url, data = {}) => http.post(url, data).then((r) => r.data)
