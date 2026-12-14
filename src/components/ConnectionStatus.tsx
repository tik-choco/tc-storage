import { connectionDiagnostics, connectionGuide } from '../app/connectionGuide.js'
import type { FetchFailure } from '../app/appTypes.js'
import type { NetworkState } from '../p2p/p2p.js'

export function ConnectionStatus(props: { autoConnect: boolean; lastFetchFailure: FetchFailure | null; networkState: NetworkState }) {
  const guide = connectionGuide(props.networkState, props.autoConnect)
  return (
    <div class={`connection-status ${guide.tone}`}>
      <span class="section-label">接続状況</span>
      <strong>{guide.title}</strong>
      <p>{guide.body}</p>
      <details>
        <summary>診断用の詳細</summary>
        <dl>
          {connectionDiagnostics(props.networkState, props.lastFetchFailure).map((row) => (
            <div key={row.label}>
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  )
}
