import type { KeepOffline } from '../app/appTypes.js'
import { vaultText } from '../vault/i18n.js'

export function KeepOfflineToggle(props: { state: KeepOffline; onChange: (on: boolean) => void }) {
  return (
    <label class="check-line">
      <input type="checkbox" checked={props.state.on} disabled={props.state.inherited} onChange={(event) => props.onChange(event.currentTarget.checked)} />
      <span>{vaultText().keepOffline}</span>
    </label>
  )
}
