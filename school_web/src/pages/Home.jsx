import { Hammer } from 'lucide-react'
import { useMe } from '../lib/me.js'
import { Card, Page } from '../ui/kit.jsx'

export function Dashboard() {
  const { user, school } = useMe()
  return (
    <Page title={`Welcome, ${user.name}`}>
      <Card><p className="text-sm">You are signed in to {school.name}. Your school overview will appear here as the modules are added.</p></Card>
    </Page>
  )
}

export const ComingSoon = ({ title }) => (
  <Page title={title}>
    <Card><div className="flex flex-col items-center gap-2 py-10 text-center"><Hammer size={26} className="text-slate-300" aria-hidden /><p className="font-medium text-slate-900">Coming soon</p><p className="text-sm text-slate-500">This module is not ready yet.</p></div></Card>
  </Page>
)
export const NotInPlan = ({ title }) => <Page title={title}><Card><p className="text-sm">This module is not available for your school right now. Contact support if you need it.</p></Card></Page>
export const NotFound = () => <Page title="Page not found"><Card><p className="text-sm">This page does not exist. Use the menu to continue.</p></Card></Page>
