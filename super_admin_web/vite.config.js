import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// "npm run demo" uses its own ports, so the sample data and the real app can run side by side.
export default defineConfig(({ mode }) => {
  const [port, api] = mode === 'demo' ? [5175, 4100] : [5174, 4000]
  return {
    plugins: [react(), tailwindcss()],
    // The API is reached through the same address, so the login cookie stays first-party.
    // host: true also opens the app to phones and computers on the same network.
    server: { host: true, port, strictPort: true, proxy: { '/api': `http://localhost:${api}` } },
  }
})
