import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'

/** The signed-in School Admin, their school and the modules it can use. */
export function useMe() {
  const { data, isPending, error, refetch } = useQuery({ queryKey: ['/auth/me'], staleTime: 60_000, refetchInterval: 5 * 60_000, retry: false })
  return { ...data, isPending, error, refetch, signedIn: Boolean(data) }
}

const luminance = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255); return 0.3 * r + 0.59 * g + 0.11 * b }
/** Uses the platform's name and colour, also before signing in. */
export function useBranding() {
  const { data } = useQuery({ queryKey: ['/auth/branding'], staleTime: Infinity })
  const color = data?.primaryColor
  useEffect(() => {
    if (!color) return
    document.documentElement.style.setProperty('--brand', color)
    document.documentElement.style.setProperty('--brand-ink', luminance(color) > 0.65 ? '#0f172a' : '#fff')
  }, [color])
  return data?.platformName ?? 'School Admin'
}
