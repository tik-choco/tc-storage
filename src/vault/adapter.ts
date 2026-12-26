import type { VaultAdapter } from '@tik-choco/mistvault'
import { compareStamp } from '../storage/crdt.js'
import type { FileRecord, FolderRecord, StorageSnapshot } from '../storage/domain.js'
import { subscribeWorkspace, withVaultHost } from './host.js'
import { keepMoveSource } from './localContent.js'
import { filePublication, folderPublication, mergeVaultStates, mergeWorkspaceRecords, parseVaultState, projectWorkspace, schema, type VaultState } from './state.js'
import { chunkedParts } from './chunks.js'
import { parts } from './parts.js'
import { vaultApp } from './onDemand.js'

type Records = Pick<StorageSnapshot, 'folders' | 'files'>

function withDeviceFields<T extends FolderRecord | FileRecord>(record: T, before: T | undefined, fields: string[]) {
  const fieldVersions = { ...record.fieldVersions }
  const row: T = { ...record }
  if (before && before.updatedAt > row.updatedAt) row.updatedAt = before.updatedAt
  for (const field of fields) {
    const k = field as keyof T
    if (before && Object.hasOwn(before, k)) row[k] = before[k]
    else delete row[k]
    const stamp = before?.fieldVersions?.[field]
    if (stamp) fieldVersions[field] = stamp
    else delete fieldVersions[field]
  }
  return Object.assign(row, { fieldVersions })
}

function restoreFile(record: FileRecord, before?: FileRecord): FileRecord {
  const file = withDeviceFields(record, before, [...filePublication, 'dataUrl'])
  if (before) keepMoveSource(file, before)
  if (before?.checksum !== file.checksum) {
    delete file.dataUrl
    delete file.fieldVersions.dataUrl
  }
  // Invalidate both locators at the edit that changed the bytes or their encryption scope.
  const changed = (['checksum', 'folderId'] as const).filter(field => file[field] !== before?.[field])
  const clear = changed.map(field => file.fieldVersions[field]).sort(compareStamp).at(-1)
  if (clear) {
    delete file.lastCid
    delete file.lastShareCid
    file.fieldVersions.lastCid = file.fieldVersions.lastShareCid = clear
  }
  return file
}

function restoreRecords(next: Records, local?: Records): Records {
  const folders = new Map(local?.folders.map(f => [f.id, f]))
  const files = new Map(local?.files.map(f => [f.id, f]))
  return {
    folders: next.folders.map(f => withDeviceFields(f, folders.get(f.id), folderPublication)),
    files: next.files.map(f => restoreFile(f, files.get(f.id))),
  }
}

export function applyWorkspace(current: StorageSnapshot, incoming: VaultState): StorageSnapshot {
  const merged = mergeWorkspaceRecords(projectWorkspace(current, {}), incoming)
  // The live union can gain a duplicate ID or exceed a bound after the controller's merge.
  parseVaultState(projectWorkspace(merged, {}))
  const scopes = new Map(current.scopeTombstones?.map(s => [s.scopeId, s]))
  return { ...current, ...restoreRecords(merged, current),
    scopeTombstones: (merged.scopeTombstones ?? []).map(s => ({ scopeId: s.scopeId, ...restoreRecords(s, scopes.get(s.scopeId)) })) }
}

export function createVaultAdapter(contents = parts): VaultAdapter<VaultState> {
  const attachments = chunkedParts(contents)
  return {
    app: vaultApp, schema, parts: attachments,
    // mistvault needs secure-context Web Crypto to mint a dirty token.
    subscribe: cb => subscribeWorkspace(() => { if (typeof globalThis.crypto?.randomUUID === 'function') cb() }),
    snapshot() {
      attachments.beginPass()
      return withVaultHost(host => parseVaultState(host.snapshot()))
    },
    parse: value => parseVaultState(value),
    merge: mergeVaultStates,
    apply: next => withVaultHost(host => host.applyWorkspace(next)),
  }
}
