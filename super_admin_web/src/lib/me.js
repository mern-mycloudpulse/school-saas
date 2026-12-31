import { useQuery } from '@tanstack/react-query'

/** The signed-in person and what they may do. The API checks every action again. */
export function useMe() {
  const { data, isPending, error } = useQuery({ queryKey: ['/auth/me'], staleTime: 60_000, retry: false })
  const can = (...list) => list.some((p) => data?.permissions.includes(p))
  return { ...data, can, isPending, error, signedIn: Boolean(data) }
}
