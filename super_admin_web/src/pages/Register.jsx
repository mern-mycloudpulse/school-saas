import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { http } from '../lib/api.js'
import { adminFields, schoolSections, toSchool } from '../lib/schoolForm.js'
import AuthShell from '../ui/AuthShell.jsx'
import PageForm from '../ui/PageForm.jsx'
import { Loading, Problem } from '../ui/kit.jsx'

export default function Register() {
  const [code, setCode] = useState(null)
  const { data, error, refetch } = useQuery({ queryKey: ['/public/register/options'] })
  if (code) return <AuthShell title="Registration received" about={`Your school code is ${code}. We will check your details and write to you by email.`} />
  if (error) return <Problem error={error} retry={refetch} />
  if (!data) return <Loading />
  const send = async (v) => setCode((await http.post('/public/register', { ...toSchool(v), consentBy: v.adminName })).data.code)
  return (
    <AuthShell wide title={`Register your school with ${data.platformName}`} about="It takes about 3 minutes. We verify every school before it goes live.">
      <PageForm submitLabel="Register school" submit={send} sections={[
        ...schoolSections(data), { title: 'School Admin', fields: adminFields },
        { title: 'Consent', fields: [{ name: 'consent', type: 'checkbox', required: true, label: 'I am allowed to register this school, and I agree to the terms and to the use of this data to run the service.' }] },
      ]}>
        {data.terms.map((t) => <details key={t.type} className="rounded-lg border border-slate-200 p-3 text-sm"><summary className="font-medium">{t.title} (version {t.version})</summary><p className="mt-2 max-h-60 overflow-auto whitespace-pre-line">{t.body}</p></details>)}
      </PageForm>
    </AuthShell>
  )
}
