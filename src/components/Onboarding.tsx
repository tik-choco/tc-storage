import { useState } from 'preact/hooks'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  HardDrive,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Upload,
  UserRound,
  X,
} from 'lucide-preact'
import { resolveLocale } from '@tik-choco/mistvault'
import { onboardingText } from './onboardingText.js'

// First-run wizard shown as a modal overlay: welcome -> profile -> data
// storage notice -> feature tour. Every step is skippable, and closing at
// any point counts as "done" — the caller owns the completion flag via
// `onClose`, so the settings screen can re-open this wizard any time.

const STEP_COUNT = 4

function inputValue(event: Event): string {
  return (event.target as HTMLInputElement).value
}

export function Onboarding(props: { initialProfileName: string; onSaveProfileName: (name: string) => void; onClose: () => void }) {
  const locale = resolveLocale()
  const t = onboardingText(locale)
  const [step, setStep] = useState(0)
  const [profileName, setProfileName] = useState(props.initialProfileName)

  function handleSaveProfileName() {
    const trimmed = profileName.trim()
    if (trimmed) props.onSaveProfileName(trimmed)
    setStep(2)
  }

  return (
    <div class="ob-overlay">
      <div class="ob-card" role="dialog" aria-modal="true" lang={locale} aria-label={t.dialogLabel}>
        <button class="ob-close" type="button" onClick={props.onClose} title={t.close} aria-label={t.close}>
          <X size={18} />
        </button>

        {step === 0 && (
          <div class="ob-body">
            <div class="ob-hero">
              <HardDrive size={36} />
            </div>
            <h2 class="ob-title">{t.welcomeTitle}</h2>
            <p class="ob-text">
              {t.welcomeBody}
            </p>
            <p class="ob-text">{t.welcomeSync}</p>
          </div>
        )}

        {step === 1 && (
          <div class="ob-body">
            <div class="ob-step-head">
              <UserRound size={22} />
              <h2 class="ob-title">{t.profileTitle}</h2>
            </div>
            <p class="ob-text">{t.profileBody}</p>
            <div class="ob-field">
              <label class="ob-label">{t.displayName}</label>
              <input
                class="ob-input"
                type="text"
                placeholder={t.displayNameExample}
                value={profileName}
                onInput={(e) => setProfileName(inputValue(e))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSaveProfileName()
                }}
              />
            </div>
          </div>
        )}

        {step === 2 && (
          <div class="ob-body">
            <div class="ob-step-head">
              <ShieldCheck size={22} />
              <h2 class="ob-title">{t.dataTitle}</h2>
            </div>
            <div class="ob-callout ob-callout-warn">
              <AlertTriangle size={18} />
              <span>
                {t.dataWarning}
              </span>
            </div>
            <p class="ob-text">{t.keyNotice}</p>
          </div>
        )}

        {step === 3 && (
          <div class="ob-body">
            <div class="ob-step-head">
              <Sparkles size={22} />
              <h2 class="ob-title">{t.doneTitle}</h2>
            </div>
            <ul class="ob-feature-list">
              <li>
                <span class="ob-feature-icon">
                  <Upload size={16} />
                </span>
                <div>
                  <strong>{t.uploadTitle}</strong>
                  <span>{t.uploadBody}</span>
                </div>
              </li>
              <li>
                <span class="ob-feature-icon">
                  <QrCode size={16} />
                </span>
                <div>
                  <strong>{t.shareTitle}</strong>
                  <span>{t.shareBody}</span>
                </div>
              </li>
              <li>
                <span class="ob-feature-icon">
                  <RefreshCw size={16} />
                </span>
                <div>
                  <strong>{t.syncTitle}</strong>
                  <span>{t.syncBody}</span>
                </div>
              </li>
              <li>
                <span class="ob-feature-icon">
                  <ShieldCheck size={16} />
                </span>
                <div>
                  <strong>{t.didTitle}</strong>
                  <span>{t.didBody}</span>
                </div>
              </li>
            </ul>
            <p class="ob-text ob-text-subtle">{t.enjoy}</p>
          </div>
        )}

        <footer class="ob-footer">
          <div class="ob-dots" aria-hidden="true">
            {Array.from({ length: STEP_COUNT }, (_, i) => (
              <span key={i} class={'ob-dot' + (i === step ? ' is-active' : '')} />
            ))}
          </div>
          <div class="ob-footer-actions">
            {step > 0 && step < 3 && (
              <button class="ob-btn" type="button" onClick={() => setStep(step - 1)}>
                <ArrowLeft size={16} />
                {t.back}
              </button>
            )}
            {step === 0 && (
              <button class="ob-btn ob-btn-accent" type="button" onClick={() => setStep(1)}>
                {t.start}
                <ArrowRight size={16} />
              </button>
            )}
            {step === 1 && (
              <>
                <button class="ob-btn ob-btn-ghost" type="button" onClick={() => setStep(2)}>
                  {t.later}
                </button>
                <button class="ob-btn ob-btn-accent" type="button" onClick={handleSaveProfileName}>
                  {t.saveNext}
                  <ArrowRight size={16} />
                </button>
              </>
            )}
            {step === 2 && (
              <button class="ob-btn ob-btn-accent" type="button" onClick={() => setStep(3)}>
                {t.next}
                <ArrowRight size={16} />
              </button>
            )}
            {step === 3 && (
              <button class="ob-btn ob-btn-accent" type="button" onClick={props.onClose}>
                <Check size={16} />
                {t.finish}
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  )
}
