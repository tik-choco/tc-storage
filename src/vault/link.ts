import { consumeVaultLink } from '@tik-choco/mistvault'
import { useEffect, useRef } from 'preact/hooks'

let pending: string | null = null
const listeners = new Set<(code: string | null) => void>()

function publish(code: string | null) {
  pending = code
  for (const listener of listeners) listener(code)
}

export function captureVaultLink() {
  let code: string | null = null
  if (typeof window !== 'undefined') try {
    code = consumeVaultLink()
  } catch { /* History may be unavailable in an embedded document. */ }
  if (code) publish(code)
}

export function watchVaultLinks() {
  captureVaultLink()
  window.addEventListener('hashchange', captureVaultLink)
  return () => window.removeEventListener('hashchange', captureVaultLink)
}

export function subscribeVaultLinks(listener: (code: string | null) => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const pendingVaultCode = () => pending
export function clearVaultLink(handledCode = pending) {
  if (pending !== null && pending === handledCode) publish(null)
}

export function useVaultLinkSettings(openSettings: () => void) {
  const open = useRef(openSettings)
  open.current = openSettings
  useEffect(() => {
    if (pendingVaultCode()) open.current()
    return subscribeVaultLinks(code => { if (code) open.current() })
  }, [])
}
