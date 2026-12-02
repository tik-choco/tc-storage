import { useEffect, useRef, useState } from 'preact/hooks'
import type { DeviceSaveBatch, DeviceSaveRequest } from '../storage/fileIO.js'

export interface PendingDeviceSave {
  id: number
  request: DeviceSaveRequest
  release: () => Promise<void>
}

// A batch can contain several files backed by one OPFS directory. Keep the
// directory alive until the last file is saved or explicitly discarded.
export function useDeviceSaveQueue() {
  const [entries, setEntries] = useState<PendingDeviceSave[]>([])
  const [cleanupFailed, setCleanupFailed] = useState(false)
  const current = useRef<PendingDeviceSave[]>([])
  const nextId = useRef(0)

  function enqueue({ requests, release }: DeviceSaveBatch) {
    let remaining = requests.length
    const added = requests.map(request => {
      let released: Promise<void> | undefined
      return {
        id: ++nextId.current,
        request,
        release: () => released ??= (async () => {
          if (--remaining === 0) await release?.()
        })(),
      }
    })
    current.current = [...current.current, ...added]
    setEntries(current.current)
  }

  async function remove(entry: PendingDeviceSave) {
    if (!current.current.includes(entry)) return
    try { await entry.release() }
    catch (error) {
      console.warn('Could not clean up a device save', error)
      setCleanupFailed(true)
    }
    current.current = current.current.filter(item => item !== entry)
    setEntries(current.current)
  }

  async function releaseAll() {
    const pending = current.current
    current.current = []
    for (const result of await Promise.allSettled(pending.map(entry => entry.release()))) {
      if (result.status === 'rejected') console.warn('Could not clean up a device save', result.reason)
    }
  }

  function clear() {
    const cleanup = releaseAll()
    setEntries([])
    setCleanupFailed(false)
    return cleanup
  }

  useEffect(() => () => { void releaseAll() }, [])
  return { entries, cleanupFailed, enqueue, remove, clear }
}
