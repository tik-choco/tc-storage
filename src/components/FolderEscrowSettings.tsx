import { resolveLocale, vaultMessage } from '@tik-choco/mistvault'
import { useEffect, useId, useState } from 'preact/hooks'
import type { FolderEscrowView } from '../app/folderEscrowController.js'
import type { FolderRecord } from '../storage/domain.js'
import { customEscrowRoomError } from '../escrow/appRooms.js'
import { escrowMessages } from '../escrow/i18n.js'
import { copyToClipboard } from '../util/clipboard.js'

type EscrowSetting = NonNullable<FolderRecord['escrow']>
type Messages = ReturnType<typeof escrowMessages>

function lastSaved(locale: string, savedAt: number, now: number) {
  const minutes = Math.max(0, Math.floor((now - savedAt) / 60000))
  if (minutes < 1) return vaultMessage(locale, 'savedNow')
  if (minutes < 60) return vaultMessage(locale, 'savedAgo', { minutes })
  if (minutes < 1440) return vaultMessage(locale, 'savedHoursAgo', { hours: Math.floor(minutes / 60) })
  if (minutes < 2880) return vaultMessage(locale, 'savedDayAgo')
  return vaultMessage(locale, 'savedDaysAgo', { days: Math.floor(minutes / 1440) })
}

function SetupSteps({ room, t }: { room: string; t: Messages }) {
  const [notice, setNotice] = useState<'roomCopied' | 'commandCopied' | 'copyError'>()
  const command = room ? `mistl escrow rooms add ${room.startsWith('-') ? '-- ' : ''}${room}` : ''
  const copy = async (value: string, message: 'roomCopied' | 'commandCopied') => {
    setNotice(await copyToClipboard(value) ? message : 'copyError')
  }

  return <>
    <ol class="folder-vault-steps">
      <li>
        <p>{t.setupAdd}</p>
        <label class="folder-vault-room">
          {t.room}
          <input readOnly value={room} placeholder={t.roomPending} onFocus={(e) => e.currentTarget.select()} />
        </label>
        {command && <code>{command}</code>}
        <div class="mv-actions">
          <button type="button" disabled={!room} onClick={() => void copy(room, 'roomCopied')}>{t.copyRoom}</button>
          <button type="button" disabled={!command} onClick={() => void copy(command, 'commandCopied')}>{t.copyCommand}</button>
        </div>
      </li>
      <li>{t.setupRestart}</li>
      <li>{t.setupConnect}</li>
    </ol>
    {notice && <p class={notice === 'copyError' ? 'mv-error' : 'mv-muted'} role="status">{t[notice]}</p>}
  </>
}

export function FolderEscrowSettings(props: {
  folder: FolderRecord
  view?: FolderEscrowView
  appRoomIds: string[]
  personalVaultRoom?: string
  onChange(setting: EscrowSetting): void
  onOpenSettings?(): void
}) {
  const locale = resolveLocale()
  const t = escrowMessages(locale)
  const id = useId()
  const setting = props.folder.escrow ?? { mode: 'auto', room: '' }
  const [draft, setDraft] = useState(setting.room)
  const [choosingCustom, setChoosingCustom] = useState(false)
  const [invalid, setInvalid] = useState<'invalidRoom' | 'roomCollision'>()
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!choosingCustom) {
      setDraft(setting.room)
      setInvalid(undefined)
    }
  }, [setting.room, setting.mode, choosingCustom])
  const view = props.view?.mode === setting.mode &&
    (setting.mode !== 'custom' || props.view.room === setting.room) ? props.view : undefined
  const status = setting.mode === 'off' ? 'off' : view?.status ?? 'searching'
  const active = status !== 'off'
  const savedAt = active ? view?.savedAt ?? 0 : 0
  useEffect(() => {
    if (!savedAt) return
    const timer = setInterval(() => setNow(Date.now()), 60000)
    return () => clearInterval(timer)
  }, [savedAt])

  const mode = choosingCustom ? 'custom' : setting.mode
  const room = setting.mode === 'custom' ? setting.room : view?.room ?? ''
  const roomError = invalid ?? (!choosingCustom && setting.mode === 'custom' && draft === setting.room
    ? customEscrowRoomError(draft, props.appRoomIds) : undefined)
  const showSetup = active && (!room || !customEscrowRoomError(room, props.appRoomIds))
  const firstSetup = !view?.providerSeen && !savedAt
  const personalRoom = props.personalVaultRoom
  const omittedFiles = view?.omittedFiles ?? 0

  const selectMode = (next: EscrowSetting['mode']) => {
    setInvalid(undefined)
    setChoosingCustom(next === 'custom')
    if (next === 'custom') setDraft(setting.room || room)
    else if (next !== setting.mode) props.onChange({ mode: next, room: '' })
  }
  const updateDraft = (value: string) => {
    setDraft(value)
    setInvalid(undefined)
  }
  const apply = () => {
    const customRoom = draft.trim()
    const error = customEscrowRoomError(customRoom, props.appRoomIds)
    if (error) {
      setInvalid(error)
      return
    }
    setInvalid(undefined)
    setChoosingCustom(false)
    props.onChange({ mode: 'custom', room: customRoom })
  }

  return (
    <section class="mv-panel folder-vault" aria-labelledby={`${id}-title`}>
      <header class="folder-vault-heading">
        <h2 id={`${id}-title`}>{t.title}</h2>
        <p>{t.explanation}</p>
        <p class="mv-muted">
          {t.personalExplanation}
          {props.onOpenSettings && <> <button type="button" class="folder-vault-settings-link" onClick={props.onOpenSettings}>{t.openSettings}</button></>}
        </p>
      </header>

      <div class="mv-status-card">
        <div class="mv-status-text" role="status" data-state={status}>
          <strong>{t[status]}</strong>
          {savedAt > 0 && <time class="mv-muted" dateTime={new Date(savedAt).toISOString()}>
            {lastSaved(locale, savedAt, Math.max(now, Date.now()))}
          </time>}
          {status === 'error' && view?.reason && <p class="mv-error">{view.reason}</p>}
          {active && view && <div class="folder-vault-progress">
            <span id={`${id}-progress`}>{t.protected(view.protectedFiles, view.totalFiles)}</span>
            <progress aria-labelledby={`${id}-progress`} value={view.protectedFiles} max={Math.max(1, view.totalFiles)} />
          </div>}
        </div>
      </div>
      {active && omittedFiles > 0 && <p class="folder-vault-warning" role="alert">
        {t.capacityOmitted(omittedFiles)}
      </p>}

      {showSetup && (firstSetup
        ? <section class="folder-vault-setup" aria-labelledby={`${id}-setup`}>
          <h3 id={`${id}-setup`}>{t.setup}</h3>
          <SetupSteps key={room} room={room} t={t} />
        </section>
        : <details class="mv-disclosure" key={room}>
          <summary>{t.setupAnother}</summary>
          <div class="mv-disclosure-body"><SetupSteps room={room} t={t} /></div>
        </details>)}

      <fieldset class="folder-vault-modes">
        <legend>{t.mode}</legend>
        {(['auto', 'custom', 'off'] as const).map((option) => (
          <label class="folder-vault-mode" key={option}>
            <input type="radio" name={`${id}-mode`} value={option} checked={mode === option}
              aria-labelledby={`${id}-${option}`} aria-describedby={`${id}-${option}-description`}
              onChange={() => selectMode(option)} />
            <span>
              <strong id={`${id}-${option}`}>{t[option]}</strong>
              <span class="mv-muted" id={`${id}-${option}-description`}>{t[`${option}Description`]}</span>
            </span>
          </label>
        ))}
        {mode === 'custom' && <div class="folder-vault-custom">
          <label class="folder-vault-room">
            {t.customRoom}
            <input value={draft} maxLength={96} autoComplete="off" spellcheck={false}
              aria-invalid={!!roomError} aria-describedby={roomError ? `${id}-room-error` : undefined}
              onInput={(e) => updateDraft(e.currentTarget.value)} />
          </label>
          {roomError && <p id={`${id}-room-error`} class="mv-error" role="alert">{t[roomError]}</p>}
          <div class="mv-actions">
            {personalRoom && !customEscrowRoomError(personalRoom, props.appRoomIds) &&
              <button type="button" onClick={() => updateDraft(personalRoom)}>{t.usePersonalRoom}</button>}
            <button type="button" class="mv-primary" onClick={apply}>{t.apply}</button>
          </div>
        </div>}
      </fieldset>

      {active && (view || room) && <details class="mv-disclosure">
        <summary>{t.details}</summary>
        <dl class="mv-disclosure-body folder-vault-details">
          {room && <div><dt>{t.room}</dt><dd><code>{room}</code></dd></div>}
          {view && <>
            <div><dt>{t.slotsInUse}</dt><dd>{view.slotsInUse}</dd></div>
            <div><dt>{t.retiredCount}</dt><dd>{view.retiredCount}</dd></div>
          </>}
        </dl>
      </details>}
    </section>
  )
}
