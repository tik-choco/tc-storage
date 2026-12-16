import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import type { FileRecord } from '../storage/domain.js'
import { isEd25519DidKey } from '../crypto/didIdentity.js'
import { createHandoffLink, decodeHandoffLink, encodeHandoffLink, takeHandoffFragment } from '../handoff/handoffLink.js'
import { MAX_FILES, MAX_STORED_TOTAL } from '../handoff/protocol.js'
import { sourceFromFile, startReceiver, startSender, type HandoffSession, type HandoffSource, type HandoffState, type HandoffTransport } from '../handoff/session.js'
import { makeHandoffSink, sweepHandoffTemps, type SaveStrategy } from '../handoff/sink.js'
import { createHandoffTransport, type IdentityProvider } from '../handoff/transport.js'
import { useDeviceSaveQueue } from '../hooks/useDeviceSaveQueue.js'

export type QuickHandoffView = {
  mode: 'send' | 'receive'
  state?: HandoffState
  preparing?: boolean
  closing?: boolean
  url?: string
  expiresAt?: number
  hint?: string
  error?: string
  strategy?: SaveStrategy
  deviceShare?: boolean
}
export type HandoffTransportFactory = (identity: IdentityProvider, options: { guest?: boolean }) => HandoffTransport

// Resolve on the actual settings update, rather than polling for startup DID
// migration. Transport supplies the abort signal and enforces a bounded wait.
export function useHandoffIdentity(nodeId: string): IdentityProvider {
  const current = useRef(nodeId)
  current.current = nodeId
  const listeners = useRef(new Set<(id: string) => void>())
  useEffect(() => {
    if (isEd25519DidKey(nodeId)) for (const listener of listeners.current) listener(nodeId)
  }, [nodeId])
  return useCallback(signal => {
    if (signal.aborted) return Promise.reject(signal.reason)
    if (isEd25519DidKey(current.current)) return Promise.resolve(current.current)
    return new Promise<string>((resolve, reject) => {
      const cleanup = () => { listeners.current.delete(ready); signal.removeEventListener('abort', abort) }
      const ready = (id: string) => { cleanup(); resolve(id) }
      const abort = () => { cleanup(); reject(signal.reason) }
      listeners.current.add(ready)
      signal.addEventListener('abort', abort, { once: true })
    })
  }, [])
}

export function startHandoffReceive(
  value: string, identity: IdentityProvider, update: (state: HandoffState) => void,
  options: { guest?: boolean; transport?: HandoffTransportFactory } = {},
) {
  const link = decodeHandoffLink(value)
  try {
    const session = startReceiver({ link, transport: (options.transport ?? createHandoffTransport)(identity, { guest: options.guest }), update })
    return { session, hint: link.n }
  } finally { link.key = '' }
}

export function isHandoffTerminal(phase: HandoffState['phase'] | undefined) {
  return phase === 'done' || phase === 'cancelled' || phase === 'failed' || phase === 'expired'
}

export function useQuickHandoff(options: {
  identity: IdentityProvider
  name?: string
  readSource?: (file: FileRecord, signal?: AbortSignal) => Promise<HandoffSource>
  guest?: boolean
  initialLink?: () => string | undefined
  transport?: HandoffTransportFactory
}) {
  const latest = useRef(options)
  latest.current = options
  const [view, setView] = useState<QuickHandoffView | null>(options.guest ? { mode: 'receive', preparing: true } : null)
  const deviceSaves = useDeviceSaveQueue()
  const session = useRef<HandoffSession>()
  const preparation = useRef<AbortController>()
  const retainedSources = useRef<HandoffSource[]>()
  const generation = useRef(0)
  function updateFor(token: number, url?: string) {
    let lastPhase: HandoffState['phase'] | undefined, lastUpdate = 0, lastCompleted = 0
    return (state: HandoffState) => {
      if (generation.current !== token) return
      const now = Date.now()
      // Keep high-throughput chunk ACKs from driving a full app render each time,
      // but always render file completion and phase transitions, including empty files.
      if (state.phase === lastPhase && state.completedFiles === lastCompleted &&
          (state.phase === 'sending' || state.phase === 'receiving') && now - lastUpdate < 100) return
      lastPhase = state.phase; lastUpdate = now; lastCompleted = state.completedFiles
      const terminal = isHandoffTerminal(state.phase)
      setView(current => current ? { ...current, state, preparing: false,
        url: state.phase === 'waiting' || state.phase === 'connecting' ? url : undefined,
        hint: terminal ? undefined : current.hint,
      } : current)
      if (state.phase !== 'waiting' && state.phase !== 'connecting') url = undefined
      if (terminal && state.phase !== 'expired') retainedSources.current = undefined
      if (terminal && state.phase !== 'done') void deviceSaves.clear()
    }
  }
  function stop(notify = true) {
    generation.current++
    preparation.current?.abort(); preparation.current = undefined
    const active = session.current
    active?.cancel(notify); session.current = undefined
    retainedSources.current = undefined
    return Promise.all([active?.finished, deviceSaves.clear()])
  }
  async function close() {
    const done = stop()
    const token = generation.current
    setView(current => current && { ...current, closing: true })
    await done
    if (generation.current === token) setView(null)
  }
  function openReceive() { void stop(); setView({ mode: 'receive' }) }
  function openSend() { void stop(); setView({ mode: 'send' }) }
  function watch(active: HandoffSession) {
    session.current = active
    void active.finished.then(() => { if (session.current === active) session.current = undefined })
  }
  function startReceive(value: string) {
    void stop()
    const token = generation.current
    setView({ mode: 'receive' })
    try {
      const { session: active, hint } = startHandoffReceive(value, latest.current.identity, updateFor(token),
        { guest: latest.current.guest, transport: latest.current.transport })
      setView(current => current && { ...current, hint })
      watch(active)
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error)
      console.debug('Quick handoff link:', raw)
      setView({ mode: 'receive', error: /expired/i.test(raw) ? 'Handoff link expired' : 'Invalid handoff link' })
    }
  }
  function beginSend(sources: HandoffSource[], token: number) {
    if (generation.current !== token) return
    retainedSources.current = sources
    const link = createHandoffLink(Date.now(), latest.current.name)
    const url = encodeHandoffLink(link)
    setView({ mode: 'send', url, expiresAt: link.exp })
    watch(startSender({
      link, transport: (latest.current.transport ?? createHandoffTransport)(latest.current.identity, {}),
      update: updateFor(token, url),
    }, sources))
    link.key = ''
  }
  function restartSend() {
    const sources = retainedSources.current
    if (!sources) return
    void stop()
    beginSend(sources, generation.current)
  }
  function sendLocal(files: FileList | null) {
    if (!files?.length) return
    void stop()
    beginSend(Array.from(files, sourceFromFile), generation.current)
  }
  async function sendStored(files: FileRecord[]) {
    if (!files.length || !latest.current.readSource) return
    void stop()
    const token = generation.current
    const controller = new AbortController()
    preparation.current = controller
    setView({ mode: 'send', preparing: true })
    try {
      if (files.length > MAX_FILES || files.reduce((n, f) => n + f.size, 0) > MAX_STORED_TOTAL) throw new Error('Maximum 128 files / 1 GiB')
      const sources: HandoffSource[] = []
      for (const file of files) sources.push(await latest.current.readSource!(file, controller.signal))
      controller.signal.throwIfAborted()
      beginSend(sources, token)
    } catch (error) {
      if (generation.current === token) setView({ mode: 'send', error: error instanceof Error ? error.message : String(error) })
    } finally {
      if (preparation.current === controller) preparation.current = undefined
    }
  }
  function accept(strategy: SaveStrategy) {
    const token = generation.current
    setView(current => current && { ...current, strategy })
    void session.current?.accept((files, signal) => makeHandoffSink(files, strategy, signal, batch => {
      signal.throwIfAborted()
      if (generation.current !== token) throw new DOMException('Transfer cancelled', 'AbortError')
      deviceSaves.enqueue(batch)
      setView(current => current && { ...current, deviceShare: true })
    }), { waitForSinkCleanup: strategy !== 'picker' })
  }
  useEffect(() => {
    const capture = () => { const fragment = takeHandoffFragment(); if (fragment) startReceive(fragment) }
    const initial = latest.current.initialLink?.()
    if (initial !== undefined) startReceive(initial)
    else if (options.guest) setView({ mode: 'receive' })
    if (!options.guest) {
      capture()
      window.addEventListener('hashchange', capture)
    }
    void sweepHandoffTemps()
    const pageHide = () => { void stop(false); setView(null) }
    window.addEventListener('pagehide', pageHide)
    return () => {
      window.removeEventListener('hashchange', capture)
      window.removeEventListener('pagehide', pageHide)
      void stop(false)
    }
  }, [])
  return { view, deviceSaves, close, openReceive, openSend, sendStored, sendLocal, startReceive, restartSend, accept, cancel: () => {
    if (preparation.current) { void stop(); setView({ mode: 'send', state: { phase: 'cancelled', files: [], bytes: 0, total: 0, completedFiles: 0 } }) }
    else if (session.current) session.current.cancel()
    else void close()
  } }
}
export type QuickHandoffController = ReturnType<typeof useQuickHandoff>
