import { render } from 'preact'
import { isGuestHandoffEntry, takeHandoffFragment } from './handoff/handoffLink.js'
import './styles.css'

// A handoff link always starts an isolated guest page, even on an existing
// user's device. Do not evaluate the normal app/vault startup in this branch.
const guest = isGuestHandoffEntry()
let fragment = guest ? takeHandoffFragment(true) : undefined
const root = document.getElementById('app')!
const startup = guest
  ? import('./handoff/GuestHandoffApp.js').then(({ GuestHandoffApp }) => {
    render(<GuestHandoffApp initialLink={() => { const value = fragment; fragment = undefined; return value }} />, root)
  })
  : import('./normalStartup.js').then(({ startNormalApp }) => startNormalApp(root))

await startup
