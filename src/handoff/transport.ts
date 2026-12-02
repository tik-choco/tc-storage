import { ensureMistRuntimeInitialized, loadMistModule } from '../storage/mistStorage.js'
import { mistRuntime } from '../p2p/mistRuntime.js'
import { readPeers, positionForSharedRoom } from '../p2p/p2pMist.js'
import { validHandoffRoom } from './handoffLink.js'
import { MAX_FRAME } from './protocol.js'
import type { HandoffTransport } from './session.js'
import { isEd25519DidKey } from '../crypto/didIdentity.js'
import { MistEventId } from '../p2p/mistEvents.js'

export type IdentityProvider = (signal: AbortSignal) => Promise<string>

// Bound a provider even if its underlying Web Crypto/startup operation cannot be cancelled.
async function awaitIdentity(provider: IdentityProvider, controller: AbortController, timeoutMs: number): Promise<string> {
  const signal = controller.signal
  const timeout = setTimeout(() => controller.abort(new Error('Handoff identity timed out')), timeoutMs)
  let onAbort!: () => void
  try {
    signal.throwIfAborted()
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason)
      signal.addEventListener('abort', onAbort, { once: true })
    })
    const id = await Promise.race([provider(signal), cancelled])
    if (!isEd25519DidKey(id)) throw new Error('Handoff identity unavailable')
    return id
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', onAbort)
  }
}

/** Independent broker lease, never added to the app's joined-room list. */
export function createHandoffTransport(identity: IdentityProvider, options: { identityTimeoutMs?: number; guest?: boolean } = {}): HandoffTransport {
  const owner = Symbol('quick handoff')
  const identityController = new AbortController()
  let closed = false
  let ready: Promise<void> | undefined
  let release: (() => void) | undefined
  let sendFrame: ((peer: string, bytes: Uint8Array) => void) | undefined
  return {
    join(room, message, peer) {
      if (closed || ready || !validHandoffRoom(room)) return Promise.reject(new Error('Invalid handoff room'))
      ready = (async () => {
        const nodeId = await awaitIdentity(identity, identityController, options.identityTimeoutMs ?? 15_000)
        if (closed) return
        const mist = await loadMistModule({ guest: options.guest })
        if (closed) return
        ensureMistRuntimeInitialized(mist, { nodeId }, { reason: 'handoff', guest: options.guest })
        const broker = mistRuntime(mist)
        const off = broker.subscribe(owner, (event, from, data, inRoom) => {
          if (closed || inRoom !== room || typeof from !== 'string' || from === nodeId) return
          if (event === MistEventId.PeerConnected || event === MistEventId.PeerDisconnected) peer(from, event === MistEventId.PeerConnected)
          else if (event === MistEventId.Raw && data instanceof Uint8Array && data.length <= MAX_FRAME) message(from, new Uint8Array(data))
        })
        release = () => { off(); broker.release(room, owner) }
        await broker.acquire(room, owner)
        if (closed) return
        const pos = positionForSharedRoom(room, nodeId)
        mist.update_position_in_room(room, pos.x, pos.y, pos.z)
        sendFrame = (id, bytes) => mist.send_message_in_room(room, id, bytes, 0)
        for (const id of readPeers(mist.get_neighbors_in_room(room))) if (id !== nodeId) peer(id, true)
      })().catch(error => { release?.(); release = undefined; throw error })
      return ready
    },
    async send(peer, data) {
      await ready
      if (closed || !sendFrame || !peer || data.length > MAX_FRAME) throw new Error('Handoff transport closed')
      sendFrame(peer, data)
    },
    leave() {
      if (closed) return
      closed = true
      identityController.abort(new Error('Handoff transport closed'))
      release?.(); release = undefined; sendFrame = undefined; ready = undefined
    },
  }
}
