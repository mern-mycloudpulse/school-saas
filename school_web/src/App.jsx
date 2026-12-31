import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { useBranding, useMe } from './lib/me.js'
import { MENU } from './lib/menu.js'
import { Loading, Problem } from './ui/kit.jsx'
import Layout from './ui/Layout.jsx'
import { Forgot, Login, SetPassword } from './pages/Auth.jsx'
import { ComingSoon, Dashboard, NotFound, NotInPlan } from './pages/Home.jsx'
import Profile from './pages/Profile.jsx'

// Add a finished module's page here. The rest show "Coming soon".
const PAGES = { dashboard: Dashboard }

function Private() {
  const { isPending, signedIn, error, refetch } = useMe()
  const at = useLocation()
  if (isPending) return <Loading />
  if (error && !signedIn && error.status !== 401) return <Problem message={error.message} retry={refetch} />
  return signedIn ? <Layout /> : <Navigate to="/login" replace state={{ from: at.pathname + at.search }} />
}

function Module({ item }) {
  const { modules } = useMe()
  if (!item.always && !modules.includes(item.key)) return <NotInPlan title={item.label} />
  const View = PAGES[item.key]
  return View ? <View /> : <ComingSoon title={item.label} />
}

export default function App() {
  useBranding()
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/forgot" element={<Forgot />} />
      <Route path="/set-password/:token" element={<SetPassword />} />
      <Route element={<Private />}>
        {MENU.map((m) => <Route key={m.key} path={m.path} element={<Module item={m} />} />)}
        <Route path="/profile" element={<Profile />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  )
}
