import { useRef, useState } from 'preact/hooks'
import type { PendingDeviceSave } from '../hooks/useDeviceSaveQueue.js'
import { describeError } from '../util/errors.js'

export function DeviceSavePanel({ entry, count, onRemove }: {
  entry: PendingDeviceSave
  count: number
  onRemove: (entry: PendingDeviceSave) => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [failed, setFailed] = useState(false)
  const inFlight = useRef(false)

  function start() {
    inFlight.current = true
    setBusy(true)
    setMessage('')
    setFailed(false)
  }

  function finish() {
    inFlight.current = false
    setBusy(false)
  }

  function reportError(error: unknown) {
    setFailed(true)
    setMessage(describeError(error, 'Could not save the file.'))
  }

  function save() {
    if (inFlight.current) return
    start()
    // The File is already prepared. Invoke share synchronously in this click,
    // not in an effect or after a Promise/await that might lose activation.
    void entry.request.save().then(async result => {
      if (result.status === 'saved') await onRemove(entry)
      else if (result.status === 'cancelled') setMessage('Sharing cancelled. You can try again.')
      else setMessage('Tap Save to device again to open the share sheet.')
    }).catch(reportError).finally(finish)
  }

  function cancel() {
    if (inFlight.current) return
    start()
    void onRemove(entry).catch(reportError).finally(finish)
  }

  return (
    <section class="delete-confirm-panel device-save-panel" aria-label="Save to device">
      <div class="panel-title"><div><span>Ready to save{count > 1 ? ` (${count} files)` : ''}</span><strong>Save to device</strong></div></div>
      <p class="device-save-name"><strong>{entry.request.fileName}</strong></p>
      <small>Tap Save to device and choose Save to Files or Save Image in the share sheet.</small>
      {message ? <p role={failed ? 'alert' : 'status'}>{message}</p> : null}
      <div class="confirm-actions">
        <button type="button" disabled={busy} onClick={cancel}>Cancel</button>
        <button type="button" class="primary" disabled={busy} onClick={save}>Save to device</button>
      </div>
    </section>
  )
}
