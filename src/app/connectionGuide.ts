import type { FetchFailure } from './appTypes.js'
import type { NetworkState } from '../p2p/p2pTypes.js'

// Pure helpers behind the settings panel's connection section: what the user can do next is kept
// apart from the technical details, which are only listed under the collapsed diagnostics.

export type ConnectionGuide = { tone: 'ok' | 'pending' | 'offline'; title: string; body: string }

export function connectionGuide(network: Pick<NetworkState, 'mode' | 'peers'>, autoConnect: boolean): ConnectionGuide {
  if (network.peers.length > 0) return {
    tone: 'ok',
    title: `${network.peers.length} 台の端末と接続しています`,
    body: '共有フォルダーの変更は自動的に同期されます。',
  }
  if (!autoConnect) return {
    tone: 'offline',
    title: '自動接続がオフです',
    body: '共有や同期を使うには、下の「Auto connect」をオンにして「Save settings」を押してください。',
  }
  if (network.mode === 'idle' || network.mode === 'connecting') return {
    tone: 'pending',
    title: '接続の準備をしています…',
    body: 'しばらくお待ちください。',
  }
  if (network.mode === 'mistlib') return {
    tone: 'offline',
    title: '接続できる相手の端末が見つかっていません',
    body: '共有元や同期先の端末でも TC Storage を開いてください。見つかると自動的に接続します。両方で開いていても見つからないときは、通信が制限された回線の可能性があるため、別の Wi-Fi やモバイル回線で試してください。',
  }
  return {
    tone: 'offline',
    title: 'ネットワークに接続できていません',
    body: 'インターネット接続を確認してください。自動的に再接続を試みています。しばらく待ってもつながらないときは、ページを再読み込みするか、別の回線で試してください。',
  }
}

export function connectionDiagnostics(network: NetworkState, failure: FetchFailure | null): Array<{ label: string; value: string }> {
  const rows = [
    { label: '通信モード', value: network.mode },
    { label: 'ピア / ルーム', value: `${network.peers.length} peers / ${network.rooms.length} rooms` },
    { label: '最後の通信イベント', value: network.lastEvent },
  ]
  if (failure) rows.push({ label: '最後の取得エラー', value: `${failure.at} ${failure.detail}` })
  return rows
}
