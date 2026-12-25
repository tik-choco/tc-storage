import { Cloud, CloudOff, HardDrive } from 'lucide-preact'
import { vaultText } from '../vault/i18n.js'
import type { FilePlacement } from '../vault/placement.js'

export function FilePlacementBadge(props: { placement: FilePlacement; iconOnly?: boolean }) {
  const text = vaultText()
  const [Icon, label, title] = props.placement === 'remote' ? [Cloud, text.remote, text.remoteTitle]
    : props.placement === 'elsewhere' ? [CloudOff, text.elsewhere, text.tooLarge]
      : [HardDrive, text.localOnly, text.localOnlyTitle]
  return props.iconOnly
    ? <span class="placement-icon" title={`${label}: ${title}`} role="img" aria-label={label}><Icon size={14} /></span>
    : <span class="status-cell placement-badge" title={title}><Icon size={15} />{label}</span>
}
