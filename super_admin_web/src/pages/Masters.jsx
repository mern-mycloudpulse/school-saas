import { Link } from 'react-router-dom'
import { BookCheck } from 'lucide-react'
import { useMe } from '../lib/me.js'
import { Page } from '../ui/kit.jsx'

/** Every master. To add one: a line here, its pages in App.jsx, and its permission in Layout.jsx. */
const MASTERS = [
  { name: 'Board rules', about: 'Admission rules of each board, and the age limits of each state', to: '/masters/board-rules', icon: BookCheck, needs: ['rules.view'] },
]

export default function Masters() {
  const { can } = useMe()
  return (
    <Page title="Masters" about="Shared lists and rules that every school uses. A change here reaches all schools.">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {MASTERS.filter((m) => can(...m.needs)).map(({ name, about, to, icon: Icon }) => (
          <Link key={to} to={to} className="card flex items-start gap-3 p-4 hover:bg-slate-50">
            <span className="rounded-lg bg-brand-soft p-2 text-brand"><Icon size={20} aria-hidden /></span>
            <span className="min-w-0"><span className="block font-semibold text-slate-900">{name}</span><span className="mt-0.5 block text-sm text-slate-500">{about}</span></span>
          </Link>
        ))}
      </div>
    </Page>
  )
}
