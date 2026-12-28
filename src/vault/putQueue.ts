import { encodeEscrowMessage, parseEscrowMessage } from '@tik-choco/mistvault'

type Put = {
  room: string; peer: string; id: string; bytes: Uint8Array
  send: (bytes: Uint8Array) => void
  /** Hands a reply to the vault client. */
  reply: (bytes: Uint8Array) => void
  waiting: boolean // Sent and unanswered.
  refusals: number
  retry?: ReturnType<typeof setTimeout>
  deadline?: ReturnType<typeof setTimeout>
}

/** Just under the client's 45 s PUT timeout, so it hears "busy" instead of suspecting a dead provider. */
export const PUT_WAIT_MS = 40_000
const RETRY_MS = [250, 500, 1000]

/**
 * mistl stores one upload per peer, across all rooms, and answers "busy" to any other.
 * mistvault uploads two parts at once and gives up on "busy" until its next cycle a minute later.
 * So uploads to a provider take turns here, and one it still refuses (it also limits uploads
 * from all peers together) is sent again shortly.
 */
export function createPutQueue() {
  const queues = new Map<string, Put[]>()

  function transmit(put: Put) {
    put.waiting = true
    put.send(put.bytes)
  }
  function remove(put: Put) {
    clearTimeout(put.retry)
    clearTimeout(put.deadline)
    const queue = queues.get(put.peer)
    const index = queue?.indexOf(put) ?? -1
    if (!queue || index < 0) return
    queue.splice(index, 1)
    if (!queue.length) queues.delete(put.peer)
    else if (index === 0) start(queue[0])
  }
  function refuse(put: Put) {
    remove(put)
    put.reply(encodeEscrowMessage({ v: 1, type: 'escrow_error', id: put.id, code: 'busy', message: 'Escrow provider busy' }))
  }
  function start(put: Put) {
    // The client is not on the stack here, so a failed send is reported as a refusal.
    try { transmit(put) } catch { put.waiting = false; refuse(put) }
  }
  function retryLater(put: Put) {
    put.waiting = false
    put.retry = setTimeout(() => start(put), RETRY_MS[Math.min(put.refusals++, RETRY_MS.length - 1)])
  }

  return {
    send(room: string, peer: string | null, bytes: Uint8Array, send: Put['send'], reply: Put['reply']) {
      const message = peer === null ? null : parseEscrowMessage(bytes)
      if (peer === null || message?.type !== 'escrow_put') { send(bytes); return }
      const put: Put = { room, peer, id: message.id, bytes: new Uint8Array(bytes), send, reply, waiting: false, refusals: 0 }
      const queue = queues.get(peer) ?? []
      queues.set(peer, queue)
      queue.push(put)
      put.deadline = setTimeout(() => {
        // An upload in progress may still be acknowledged; only its turn ends.
        if (put.waiting) remove(put)
        else refuse(put)
      }, PUT_WAIT_MS)
      if (queue[0] !== put) return
      try { transmit(put) } catch (error) { remove(put); throw error }
    },
    /** Returns whether the reply was consumed and must not reach the client. */
    receive(room: string, peer: string, bytes: Uint8Array): boolean {
      const put = queues.get(peer)?.[0]
      if (!put?.waiting || put.room !== room) return false
      const message = parseEscrowMessage(bytes)
      if (!message || !('id' in message) || message.id !== put.id) return false
      if (message.type === 'escrow_error' && message.code === 'busy') {
        retryLater(put)
        return true
      }
      remove(put)
      return false
    },
    /** Forgets uploads the client no longer waits for. */
    drop(room: string, peer?: string) {
      const gone = [...queues.values()].flat().filter(put => put.room === room && (peer === undefined || put.peer === peer))
      // Later entries first, so none of them is started on the way out.
      for (const put of gone.reverse()) remove(put)
    },
  }
}
