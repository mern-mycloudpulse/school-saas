// One place that holds the open dialogs and messages, so any code can open them.
let state = { dialogs: [], toasts: [] }
const listeners = new Set()
let id = 0
const set = (next) => {
  state = { ...state, ...next }
  listeners.forEach((l) => l())
}
export const subscribe = (l) => {
  listeners.add(l)
  return () => listeners.delete(l)
}
export const snapshot = () => state

export function toast(message, kind = 'success') {
  const item = { id: ++id, message, kind }
  set({ toasts: [...state.toasts.slice(-3), item] })
  setTimeout(() => closeToast(item.id), kind === 'error' ? 8000 : 5000)
}
export const closeToast = (key) => set({ toasts: state.toasts.filter((t) => t.id !== key) })

/** Opens a dialog. Resolves with the value passed to close(), or undefined when dismissed. */
export const openDialog = (config) =>
  new Promise((resolve) => set({ dialogs: [...state.dialogs, { ...config, id: ++id, resolve }] }))
export function closeDialog(key, value) {
  const d = state.dialogs.find((x) => x.id === key)
  set({ dialogs: state.dialogs.filter((x) => x.id !== key) })
  d?.resolve(value)
}

/**
 * Opens a form. submit(values) runs when the person confirms and errors stay in the form.
 * fields: [{ name, label, type, options, required, hint, show(values), half }]
 */
export const openForm = (config) => openDialog({ kind: 'form', ...config })
export const openView = (title, content, wide) => openDialog({ kind: 'view', title, content, wide })
