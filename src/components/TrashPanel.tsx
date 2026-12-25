import { FileText, Folder, RotateCcw, Trash2, X } from 'lucide-preact'
import { useState } from 'preact/hooks'
import { formatBytes } from '../storage/domain.js'
import type { TrashItem } from '../storage/trash.js'
import { trashText } from './trashText.js'

export function TrashPanel(props: {
  items: TrashItem[]
  onClose: () => void
  onPurge: (items: TrashItem[]) => void
  onRestore: (item: TrashItem) => void
}) {
  const text = trashText()
  const [confirming, setConfirming] = useState<string | null>(null)
  const purge = (items: TrashItem[]) => { setConfirming(null); props.onPurge(items) }

  return (
    <section class="trash-panel">
      <div class="panel-title">
        <div><strong>{text.title}</strong></div>
        <button type="button" onClick={props.onClose} title={text.close}><X size={17} /></button>
      </div>
      {props.items.length === 0 ? <div class="empty-detail compact">{text.empty}</div> : (
        <ul class="trash-list">
          {props.items.map((item) => {
            const key = `${item.type}:${item.id}`
            return (
              <li class="trash-item" key={key}>
                {item.type === 'folder' ? <Folder size={18} /> : <FileText size={18} />}
                <div>
                  <strong title={item.name}>{item.name}</strong>
                  <span>{[item.type === 'folder' ? text.files(item.fileCount) : '', formatBytes(item.size), text.days(item.daysLeft)].filter(Boolean).join(' · ')}</span>
                </div>
                <span class="trash-actions">
                  {confirming === key ? (
                    <>
                      <button type="button" onClick={() => setConfirming(null)} title={text.cancel} aria-label={text.cancel}><X size={16} /></button>
                      <button type="button" class="danger" onClick={() => purge([item])} title={text.confirm} aria-label={`${text.confirm}: ${item.name}`}><Trash2 size={16} /></button>
                    </>
                  ) : (
                    <>
                      <button type="button" onClick={() => props.onRestore(item)} title={text.restore} aria-label={`${text.restore}: ${item.name}`}><RotateCcw size={16} /></button>
                      <button type="button" onClick={() => setConfirming(key)} title={text.purge} aria-label={`${text.purge}: ${item.name}`}><Trash2 size={16} /></button>
                    </>
                  )}
                </span>
              </li>
            )
          })}
        </ul>
      )}
      {props.items.length > 0 ? (
        <div class="confirm-actions">
          {confirming === 'all' ? <button type="button" onClick={() => setConfirming(null)}>{text.cancel}</button> : <span />}
          <button type="button" class="danger" onClick={() => confirming === 'all' ? purge(props.items) : setConfirming('all')}>
            {confirming === 'all' ? text.confirm : text.purgeAll}
          </button>
        </div>
      ) : null}
    </section>
  )
}
