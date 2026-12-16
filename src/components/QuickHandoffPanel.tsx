import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { Check, CheckCircle2, LoaderCircle, X } from 'lucide-preact'
import { isHandoffTerminal, type QuickHandoffController } from '../app/useQuickHandoff.js'
import { handoffError, handoffText } from '../handoff/i18n.js'
import { availableSaveStrategy, MEMORY_LIMIT, type SaveStrategy } from '../handoff/sink.js'
import type { HandoffState } from '../handoff/session.js'
import { scanQr } from '../qr/qrScanner.js'
import { formatBytes } from '../storage/domain.js'
import { ShareQrCode } from './ShareQrCode.js'
import { copyToClipboard } from '../util/clipboard.js'
import { DeviceSavePanel } from './DeviceSavePanel.js'

function clock(seconds: number) {
  const n = Math.max(0, Math.ceil(seconds))
  return Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0')
}

// Sample displayed (already throttled) bytes; include idle time so speed and ETA
// don't remain misleadingly high when the connection pauses.
function useTransferSpeed(state?: HandoffState) {
  const bytes = useRef(state?.bytes ?? 0)
  bytes.current = state?.bytes ?? 0
  const [speed, setSpeed] = useState(0)
  const moving = state?.phase === 'sending' || state?.phase === 'receiving'
  useEffect(() => {
    setSpeed(0)
    if (!moving) return
    const samples = [{ time: performance.now(), bytes: bytes.current }]
    const timer = window.setInterval(() => {
      const time = performance.now()
      samples.push({ time, bytes: bytes.current })
      while (samples.length > 2 && samples[1].time <= time - 3000) samples.shift()
      const first = samples[0]
      setSpeed(Math.max(0, Math.round((bytes.current - first.bytes) * 1000 / (time - first.time))))
    }, 250)
    return () => window.clearInterval(timer)
  }, [moving])
  return moving ? speed : 0
}

export function QuickHandoffPanel({ handoff, guest = false, onClose }: {
  handoff: QuickHandoffController; guest?: boolean; onClose?: () => void | Promise<void>
}) {
  const view = handoff.view!
  const t = handoffText()
  const [paste, setPaste] = useState('')
  const [scanning, setScanning] = useState(false)
  const [cameraError, setCameraError] = useState(false)
  const [chosen, setChosen] = useState<SaveStrategy>()
  const [opfsAvailable, setOpfsAvailable] = useState<boolean | undefined>()
  const [copied, setCopied] = useState(false)
  const [now, setNow] = useState(Date.now)
  const video = useRef<HTMLVideoElement>(null)
  const linkInput = useRef<HTMLInputElement>(null)
  const cardRef = useRef<HTMLElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const allowUnload = useRef(false)
  const state = view.state
  const phase = state?.phase
  const deviceSaves = handoff.deviceSaves.entries
  const terminal = isHandoffTerminal(phase)
  const active = !terminal && (Boolean(state) || view.preparing)
  const showInput = view.mode === 'receive' && !view.closing && (!state || (terminal && phase !== 'done')) && !view.preparing
  const preferred = availableSaveStrategy(state?.files ?? [])
  const strategy = chosen ?? (preferred === 'opfs' && opfsAvailable === false ? 'memory' : preferred)
  const checking = strategy === 'opfs' && opfsAvailable === undefined
  const tooBig = strategy === 'memory' && (state?.total ?? 0) > MEMORY_LIMIT
  const progress = phase === 'sending' || phase === 'receiving' || phase === 'reconnecting' || phase === 'verifying'
  const speed = useTransferSpeed(state)
  const percent = state?.total ? Math.floor(100 * state.bytes / state.total) : phase === 'verifying' ? 100 : 0
  const error = view.error ?? state?.error
  const friendly = useMemo(() => error ? handoffError(error, t) : undefined, [error, t])
  const connect = (value: string) => {
    setPaste(''); setScanning(false); setCameraError(false); setChosen(undefined); setOpfsAvailable(undefined)
    handoff.startReceive(value)
  }
  const requestClose = () => {
    if (view.closing || (active && !window.confirm(t.cancelConfirm))) return
    if (deviceSaves.length && !window.confirm(t.discardSaves)) return
    allowUnload.current = true
    void (onClose ?? handoff.close)()
  }
  const requestCancel = () => {
    if (!view.closing && window.confirm(t.cancelConfirm)) handoff.cancel()
  }
  const closeRef = useRef(requestClose)
  closeRef.current = requestClose
  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    closeButton.current?.focus()
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeRef.current() }
      if (event.key === 'Tab' && !guest) {
        const focusable = Array.from(cardRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), summary, a[href]') ?? [])
          .filter(element => element.getClientRects().length > 0)
        const first = focusable[0], last = focusable.at(-1)
        if (first && last && (event.shiftKey ? document.activeElement === first : document.activeElement === last)) {
          event.preventDefault()
          ;(event.shiftKey ? last : first).focus()
        }
      }
    }
    window.addEventListener('keydown', escape, true)
    return () => {
      window.removeEventListener('keydown', escape, true)
      if (previousFocus?.isConnected) previousFocus.focus()
    }
  }, [])
  useEffect(() => {
    if (!scanning || !showInput || !video.current) return
    return scanQr(video.current, connect, () => { setCameraError(true); setScanning(false) })
  }, [scanning, showInput])
  useEffect(() => {
    setCopied(false)
    if (!view.url) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [view.url])
  useEffect(() => {
    if (!showInput) { setPaste(''); setScanning(false) }
  }, [showInput])
  useEffect(() => {
    if (view.mode !== 'receive' || phase !== 'confirm') return
    let live = true
    void (async () => {
      try {
        if (typeof navigator.storage?.getDirectory !== 'function') throw new Error('OPFS unavailable')
        await navigator.storage.getDirectory()
        if (live) setOpfsAvailable(true)
      } catch { if (live) { setOpfsAvailable(false); setChosen(current => current === 'opfs' ? undefined : current) } }
    })()
    return () => { live = false }
  }, [view.mode, phase])
  // The browser may terminate a page without allowing its asynchronous disk
  // cleanup to finish. Warn about leaving while there is an active transfer.
  useEffect(() => {
    if ((!active && !deviceSaves.length) || view.closing) return
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!allowUnload.current) { event.preventDefault(); event.returnValue = '' }
    }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [active, view.closing, deviceSaves.length])
  const status = view.preparing ? (view.mode === 'receive' ? t.connecting : t.preparing) : phase === 'confirm' ? (view.mode === 'send' ? t.confirmSend : t.confirmReceive) : phase ? t[phase] : undefined
  const connected = view.mode === 'send' && (phase === 'confirm' || progress)
  const remaining = clock(((view.expiresAt ?? now) - now) / 1000)
  const files = state?.files ?? []
  const card = (
    <section ref={cardRef} class={guest ? 'quick-handoff guest-handoff-card' : 'floating-popover centered-popover quick-handoff'} role="dialog" aria-modal={guest ? undefined : true} aria-label={view.mode === 'send' ? t.send : t.receive}>
      <div class="floating-popover-content">
        <div class="panel-title">
          <strong>{view.mode === 'send' ? t.send : t.receive}</strong>
          <button ref={closeButton} type="button" class="quick-handoff-close" onClick={requestClose} disabled={view.closing} aria-label={t.close}><X size={20} aria-hidden="true" /></button>
        </div>
        {phase !== 'done' ? <p class="quick-handoff-muted">{t.info}</p> : null}
        {view.hint && !terminal ? <p class="quick-handoff-peer">{t.from}: {view.hint}</p> : null}
        {view.mode === 'send' && !state && !view.preparing && !view.closing ? <label class="quick-handoff-file-picker">{t.chooseFiles}<input type="file" multiple onChange={event => { handoff.sendLocal(event.currentTarget.files); event.currentTarget.value = '' }} /></label> : null}
        {view.url && !view.closing ? <>
          <div class="quick-handoff-qr-heading"><p>{t.qrHint}</p><span class="quick-handoff-countdown" aria-label={t.remaining}>{t.remaining} {remaining}</span></div>
          <ShareQrCode value={view.url} label={t.send} alwaysVisible unavailableText={{ title: t.qrUnavailable, hint: t.qrUnavailableHint }} />
          <label class="file-share-key"><span>{t.link}</span><div class="quick-handoff-paste">
            <input ref={linkInput} value={view.url} readOnly onFocus={event => event.currentTarget.select()} />
            <button type="button" onClick={() => {
              void copyToClipboard(view.url!).then(ok => { if (ok) setCopied(true); else linkInput.current?.select() })
            }}>{copied ? t.copied : t.copy}</button>
          </div></label>
        </> : null}
        {phase === 'done' ? <div class="quick-handoff-success" role="status">
          <CheckCircle2 size={52} strokeWidth={1.6} aria-hidden="true" />
          <h2>{view.mode === 'receive' ? t.doneReceive : t.doneSend}</h2>
          {guest && !view.deviceShare ? <p>{t.guestDone}</p> : null}
          {view.mode === 'receive' && view.strategy !== 'picker' && !view.deviceShare ? <p>{t.downloaded}</p> : null}
        </div> : status ? <div class={'quick-handoff-status' + (phase === 'expired' ? ' expired' : '')} role="status" aria-live="polite">
          {!terminal && (view.preparing || phase === 'connecting' || phase === 'waiting' || phase === 'choosing' || phase === 'reconnecting' || phase === 'verifying') ? <LoaderCircle class="quick-handoff-spinner" size={18} aria-hidden="true" /> : null}
          {connected && phase !== 'confirm' && phase !== 'reconnecting' ? <span class="quick-handoff-connected"><Check size={16} aria-hidden="true" />{t.connected}</span> : null}
          <span>{status}</span>
        </div> : null}
        {phase === 'done' && deviceSaves[0] ? <DeviceSavePanel key={deviceSaves[0].id} entry={deviceSaves[0]} count={deviceSaves.length} onRemove={handoff.deviceSaves.remove} /> : null}
        {handoff.deviceSaves.cleanupFailed ? <p class="quick-handoff-error" role="alert">{t.cleanupError}</p> : null}
        {friendly ? <p class="quick-handoff-error" role="alert">{friendly}</p> : null}
        {phase === 'expired' ? <p class="quick-handoff-muted">{t.expiredHint}</p> : null}
        {phase === 'expired' && view.mode === 'send' ? <button type="button" class="primary" onClick={handoff.restartSend}>{t.newQr}</button> : null}
        {progress && state ? <div class="quick-handoff-progress">
          <div class="quick-handoff-progress-heading"><strong>{percent}%</strong><span>{formatBytes(state.bytes)} / {formatBytes(state.total)}</span></div>
          <div class="quick-handoff-progress-track" role="progressbar" aria-label={status} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <div class="quick-handoff-progress-fill" style={{ width: percent + '%' }} />
          </div>
          <div class="quick-handoff-progress-meta"><span>{formatBytes(speed)}/s</span><span>{t.eta}: {phase === 'verifying' ? '—' : speed > 0 ? clock((state.total - state.bytes) / speed) : t.calculating}</span></div>
          {state.completedFiles < files.length ? <p class="quick-handoff-current">{state.completedFiles + 1}/{files.length} {files[state.completedFiles].name}</p> : null}
        </div> : null}
        {files.length ? <div class="quick-handoff-manifest">
          <div class="quick-handoff-summary"><strong>{t.fileCount(files.length)}</strong><span>{formatBytes(state!.total)}</span></div>
          <ul class="quick-handoff-files">{files.map((file, i) => <li key={i} class={i < state!.completedFiles ? 'completed' : progress && i === state!.completedFiles ? 'current' : ''}>
            <span class="quick-handoff-file-name">{i < state!.completedFiles ? <Check size={16} aria-label={t.completed} /> : <span class="quick-handoff-file-dot" aria-hidden="true" />}{file.name}</span><strong>{formatBytes(file.size)}</strong>
          </li>)}</ul>
        </div> : null}
        {view.mode === 'receive' && phase === 'confirm' && !view.closing ? <>
          {tooBig ? <p class="quick-handoff-error" role="alert">{t.limited}</p> : null}
          {checking ? <p role="status">{t.checking}</p> : null}
          <button type="button" class="primary quick-handoff-accept" disabled={tooBig || checking} onClick={() => handoff.accept(strategy)}>{t.accept}</button>
          {strategy !== 'picker' ? <p class="quick-handoff-muted">{t.browserWarning}</p> : null}
          <details class="quick-handoff-details">
            <summary>{t.details}</summary>
            <label>{t.saveMethod}
              <select value={strategy} onChange={event => setChosen(event.currentTarget.value as SaveStrategy)}>
                {preferred === 'picker' ? <option value="picker">{t.picker}</option> : null}
                {typeof navigator.storage?.getDirectory === 'function' && opfsAvailable !== false ? <option value="opfs">{t.opfs}</option> : null}
                <option value="memory">{t.memory}</option>
              </select>
            </label>
          </details>
        </> : null}
        {showInput ? <>
          <button type="button" onClick={() => { setCameraError(false); setScanning(!scanning) }}>{scanning ? t.stopScan : t.scan}</button>
          {scanning ? <video ref={video} muted playsInline class="quick-handoff-video" /> : null}
          {cameraError ? <p class="quick-handoff-error" role="alert">{t.cameraError}</p> : null}
          <form class="quick-handoff-paste" onSubmit={event => { event.preventDefault(); connect(paste) }}>
            <input aria-label={t.paste} placeholder={t.paste} autocomplete="off" spellcheck={false} value={paste} onInput={event => setPaste(event.currentTarget.value)} />
            <button type="submit" disabled={!paste.trim()}>{t.connect}</button>
          </form>
        </> : null}
        <button type="button" class={phase === 'done' && !deviceSaves.length ? 'primary' : ''} disabled={view.closing} onClick={active ? requestCancel : requestClose}>{active ? t.cancel : t.close}</button>
      </div>
    </section>
  )
  return guest ? card : <div class="floating-popover-layer quick-handoff-layer" onClick={event => { if (event.currentTarget === event.target) requestClose() }}>{card}</div>
}
