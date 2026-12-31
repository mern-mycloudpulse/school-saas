const zone = { timeZone: 'Asia/Kolkata' }
export const date = (v) => (v ? new Date(v).toLocaleDateString('en-IN', { ...zone, day: '2-digit', month: 'short', year: 'numeric' }) : '–')
export const dateTime = (v) => (v ? new Date(v).toLocaleString('en-IN', { ...zone, day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '–')
/** Value for a date box, in India time. */
export const dateInput = (v) => (v ? new Date(v).toLocaleDateString('en-CA', zone) : '')
export const dateTimeInput = (v) => (v ? new Date(v).toLocaleString('sv-SE', zone).slice(0, 16).replace(' ', 'T') : '')
export const today = () => dateInput(new Date())
export const daysAgo = (n) => dateInput(Date.now() - n * 86_400_000)

export const money = (paise) => (paise === undefined || paise === null ? '–' : `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`)
export const number = (n) => (n === undefined || n === null ? '–' : Number(n).toLocaleString('en-IN', { maximumFractionDigits: 1 }))
export const hours = (h) => (h === null || h === undefined ? '–' : h < 1 ? `${Math.round(h * 60)} min` : h < 48 ? `${number(h)} h` : `${number(h / 24)} days`)
export const show = (value, type) =>
  value === null || value === undefined ? '–' : type === 'money' ? money(value) : type === 'percent' ? `${number(value)}%` : type === 'hours' ? hours(value) : type === 'rating' ? `${number(value)} of 5` : number(value)

const WORDS = { CBSE: 'CBSE', ICSE: 'ICSE', NEW: 'New', DUE: 'Payment due', GRACE: 'Grace period', P1: 'P1 Critical', P2: 'P2 High', P3: 'P3 Normal', P4: 'P4 Low', SMS: 'SMS', WHATSAPP: 'WhatsApp', RAZORPAY: 'Razorpay', DPA: 'Data processing', ADDON: 'Add-on', KEEP: 'Access kept', WRITTEN_OFF: 'Written off', ALL: 'All schools', ASSIGNED: 'Assigned schools' }
/** PENDING_VERIFICATION becomes "Pending verification". */
export const words = (v) => (v === null || v === undefined || v === '' ? '–' : WORDS[v] ?? (/^[A-Z][A-Z0-9_]*$/.test(v) && v.length > 3 ? v[0] + v.slice(1).toLowerCase().replaceAll('_', ' ') : String(v)))
/** billing.payment.verify becomes "Billing: payment verify". */
export const actionName = (a) => {
  const [first, ...rest] = a.split('.')
  const tidy = rest.join(' ').replaceAll('_', ' ')
  return `${first[0].toUpperCase()}${first.slice(1)}${tidy ? `: ${tidy}` : ''}`
}
export const count = (n, word) => `${Number(n).toLocaleString('en-IN')} ${word}${n === 1 ? '' : 's'}`
export const until = (v) => {
  const mins = Math.round((new Date(v) - Date.now()) / 60_000)
  const n = Math.abs(mins)
  const size = n < 60 ? `${n} min` : n < 2880 ? `${Math.round(n / 60)} h` : `${Math.round(n / 1440)} days`
  return mins < 0 ? `${size} late` : `${size} left`
}
