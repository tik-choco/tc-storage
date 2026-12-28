import { createMistVaultTransport, EscrowRequestError, type EscrowTransport, type MistNodeLike, type MistVaultTransportOptions } from '@tik-choco/mistvault'
import { vaultText } from './i18n.js'
import { mistRuntime } from '../p2p/mistRuntime.js'
import { readPeers } from '../p2p/p2pMist.js'
import { ensureMistRuntimeInitialized, loadMistModule } from '../storage/mistStorage.js'
import { appRoomConflict, subscribeVaultRooms, withVaultHost } from './host.js'
import { MistEventId } from '../p2p/mistEvents.js'
import { createPutQueue } from './putQueue.js'

export async function vaultMist() {
  const mist = await loadMistModule()
  ensureMistRuntimeInitialized(mist)
  return mist
}

const storageAdd = async (name: string, bytes: Uint8Array) => (await vaultMist()).storage_add(name, bytes)
const storageGet = async (cid: string) => (await vaultMist()).storage_get(cid)

export function createVaultTransport(overrides: Partial<Omit<MistVaultTransportOptions, 'events'>> = {}): EscrowTransport {
  const options = { createNode: createVaultNode, storageAdd, storageGet, ...overrides,
    events: { raw: MistEventId.Raw, peerConnected: MistEventId.PeerConnected, peerDisconnected: MistEventId.PeerDisconnected } }
  const blobs = createMistVaultTransport(options)
  const rooms = new Map<string, {
    transport: EscrowTransport; refs: number; joined: Promise<void>; close: () => void
  }>()
  const puts = createPutQueue()
  const messages = new Map<string, Set<(id: string, bytes: Uint8Array) => void>>()
  const peers = new Map<string, Set<(id: string, joined: boolean) => void>>()
  function subscribe<T>(listeners: Map<string, Set<T>>, room: string, cb: T) {
    const set = listeners.get(room) ?? new Set<T>()
    listeners.set(room, set)
    set.add(cb)
    return () => { set.delete(cb); if (!set.size) listeners.delete(room) }
  }
  const deliver = (id: string, from: string, bytes: Uint8Array) => {
    for (const cb of messages.get(id) ?? []) cb(from, bytes)
  }
  return {
    join(id) {
      const previous = rooms.get(id)
      if (previous) { previous.refs++; return previous.joined }
      // A fresh library transport isolates retries from the retired native join.
      const node = options.createNode()
      const transport = createMistVaultTransport({ ...options, createNode: () => node })
      const offMessage = transport.onMessage(id, (from, bytes) => {
        if (!puts.receive(id, from, bytes)) deliver(id, from, bytes)
      })
      const offPeer = transport.onPeer(id, (from, joined) => {
        if (!joined) puts.drop(id, from)
        for (const cb of peers.get(id) ?? []) cb(from, joined)
      })
      let cancel!: () => void
      const cancelled = new Promise<never>((_, reject) => {
        cancel = () => reject(new EscrowRequestError('closed', 'Escrow client closed'))
      })
      const room = {
        transport, refs: 1, joined: Promise.race([transport.join(id), cancelled]),
        close() {
          cancel()
          puts.drop(id)
          offMessage()
          offPeer()
          transport.leave(id)
          // mistvault defers its call to leaveRoom until join completes.
          node.leaveRoom(id)
        },
      }
      rooms.set(id, room)
      void room.joined.catch(() => {
        if (rooms.get(id) === room) { rooms.delete(id); room.close() }
      })
      return room.joined
    },
    leave(id) {
      const room = rooms.get(id)
      if (!room || --room.refs) return
      rooms.delete(id)
      room.close()
    },
    send(id, to, bytes) {
      const room = rooms.get(id)
      if (!room) throw new EscrowRequestError('transport', 'Vault room not joined')
      puts.send(id, to, bytes, data => room.transport.send(id, to, data), data => { if (to) deliver(id, to, data) })
    },
    onMessage: (id, cb) => subscribe(messages, id, cb),
    onPeer: (id, cb) => subscribe(peers, id, cb),
    storageAdd: blobs.storageAdd,
    storageGet: blobs.storageGet,
  }
}

export function createVaultNode(load = vaultMist): MistNodeLike {
  const owner = Symbol('personal vault lease')
  const peers = new Set<string>()
  let api: Awaited<ReturnType<typeof load>>
  let room: string | undefined
  let onEvent: Parameters<MistNodeLike['onEvent']>[0]
  let offEvents: (() => void) | undefined
  let offRooms: (() => void) | undefined

  function leave() {
    if (!room) return
    const id = room
    room = undefined
    offEvents?.()
    offRooms?.()
    mistRuntime(api).release(id, owner)
    for (const peer of peers) onEvent(MistEventId.PeerDisconnected, peer, undefined, id)
    peers.clear()
  }
  return {
    async init() { await withVaultHost(() => undefined); api = await load() },
    onEvent(cb) { onEvent = cb },
    async joinRoom(id) {
      if (appRoomConflict(id)) throw new Error(vaultText().collision)
      const broker = mistRuntime(api)
      room = id
      offEvents = broker.subscribe(owner, (event, from, payload, eventRoom) => {
        if (room !== id || eventRoom !== id || typeof from !== 'string' || !broker.owns(id, owner)) return
        if (event === MistEventId.PeerConnected || event === MistEventId.Raw) peers.add(from)
        else if (event === MistEventId.PeerDisconnected) peers.delete(from)
        else return
        onEvent(event, from, payload, id)
      })
      // Also exclude retained folder rooms and the home room while folder sync is offline.
      offRooms = subscribeVaultRooms(() => {
        if (appRoomConflict(id)) { broker.retireEscrowPeers(id); leave() }
      })
      try {
        await broker.acquireEscrow(id, owner, leave)
        if (room !== id || !broker.owns(id, owner)) throw new Error(vaultText().collision)
        const present = readPeers(api.get_neighbors_in_room(id))
        broker.rememberEscrowPeers(id, present)
        for (const peer of present) {
          if (!peers.has(peer)) { peers.add(peer); onEvent(MistEventId.PeerConnected, peer, undefined, id) }
        }
      } catch (error) { leave(); throw error }
    },
    leaveRoom: leave,
    sendMessage(to, bytes, delivery = 0, id) {
      if (!room || id !== room || !mistRuntime(api).owns(room, owner)) throw new Error(vaultText().collision)
      api.send_message_in_room(room, to ?? '', bytes, delivery)
    },
  }
}
