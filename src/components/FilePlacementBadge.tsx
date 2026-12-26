import { Cloud, CloudOff, HardDrive, TriangleAlert, Clock } from 'lucide-preact'
import { vaultText } from '../vault/i18n.js'
import type { FilePlacement } from '../vault/placement.js'

export function FilePlacementBadge(props: { placement: FilePlacement; iconOnly?: boolean }) {
  const text = vaultText()
  const [Icon, label, title] = ({
    remote: [Cloud, text.remote, text.remoteTitle],
    elsewhere: [CloudOff, text.elsewhere, text.tooLarge],
    'local-only': [HardDrive, text.localOnly, text.localOnlyTitle],
    unsaved: [Clock, text.unsaved, text.unsavedTitle],
    full: [TriangleAlert, text.full, text.storageFull],
  } as const)[props.placement]
  return props.iconOnly
    ? <span class="placement-icon" title={`${label}: ${title}`} role="img" aria-label={label}><Icon size={14} /></span>
    : <span class="status-cell placement-badge" title={title}><Icon size={15} />{label}</span>
}
