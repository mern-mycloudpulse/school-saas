import { GraduationCap } from 'lucide-react'

export default function AuthShell({ title, about, wide, children }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center p-4">
      <div className={`card w-full p-6 shadow-sm sm:p-8 ${wide ? 'max-w-2xl' : 'max-w-sm'}`}>
        <span className="mb-5 inline-flex rounded-xl bg-brand p-2.5 text-brand-ink"><GraduationCap size={24} aria-hidden /></span>
        <h1 className="text-xl font-semibold">{title}</h1>
        {about && <p className="mt-1 mb-5 text-sm text-slate-500">{about}</p>}
        {children}
      </div>
    </main>
  )
}
