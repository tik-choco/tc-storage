import { useEffect, useState } from 'preact/hooks'
import { CheckCircle2, ShieldCheck } from 'lucide-preact'
import { useQuickHandoff, type HandoffTransportFactory } from '../app/useQuickHandoff.js'
import { QuickHandoffPanel } from '../components/QuickHandoffPanel.js'
import { createDidIdentity } from '../crypto/didIdentity.js'
import { handoffText } from './i18n.js'
import { leaveGuestHandoffEntry } from './handoffLink.js'
import type { IdentityProvider } from './transport.js'

// Use only the public node id; no persistent or shared DID identity is loaded.
export const guestIdentity: IdentityProvider = async signal => {
  signal.throwIfAborted()
  const identity = await createDidIdentity()
  signal.throwIfAborted()
  identity.privateKeyPkcs8 = ''
  return identity.did
}

export function GuestHandoffApp({ initialLink, transport }: { initialLink: () => string | undefined; transport?: HandoffTransportFactory }) {
  const handoff = useQuickHandoff({ identity: guestIdentity, guest: true, initialLink, transport })
  const [closeHint, setCloseHint] = useState(false)
  const t = handoffText()
  const root = location.pathname
  useEffect(() => {
    document.documentElement.lang = navigator.language.toLowerCase().startsWith('ja') ? 'ja' : 'en'
    document.title = t.guestTitle
  }, [])
  const closeTab = async () => {
    if (handoff.view?.state?.phase !== 'done' || handoff.deviceSaves.entries.length) await handoff.close()
    setCloseHint(true)
    window.close()
  }
  return (
    <main class="guest-handoff-page">
      <header class="guest-handoff-header">
        <ShieldCheck size={22} aria-hidden="true" />
        <span>{t.guestTitle}</span>
      </header>
      {handoff.view ? <QuickHandoffPanel handoff={handoff} guest onClose={closeTab} /> :
        <section class="quick-handoff guest-handoff-card guest-handoff-closed" role="status">
          <CheckCircle2 size={40} aria-hidden="true" />
          <p>{t.guestClosed}</p>
          <button type="button" onClick={() => window.close()}>{t.close}</button>
        </section>}
      {closeHint && handoff.view ? <p role="status" class="guest-handoff-info">{t.tabClose}</p> : null}
      {!handoff.deviceSaves.entries.length && (!handoff.view || (!handoff.view.state && !handoff.view.preparing) || ['done', 'failed', 'expired', 'cancelled'].includes(handoff.view.state?.phase ?? '') || handoff.view.error) ?
        <a class="guest-handoff-open-app" href={root} onClick={event => {
          if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) leaveGuestHandoffEntry()
        }}>{t.openApp}</a> : null}
    </main>
  )
}
