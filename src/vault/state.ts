import { HASH_RE, isRecord, safeInt, stableStringify } from '@tik-choco/mistvault'
import { compareStamp, mergeSnapshots, normalizeFileVersions, normalizeFolderVersions } from '../storage/crdt.js'
import type { FileRecord, FolderRecord, StorageSnapshot } from '../storage/domain.js'
import { vaultText } from './i18n.js'
import { mergeFolderKeys } from './folderKeys.js'

export const schema = 'tc-storage/vault/1'
type Records = Pick<StorageSnapshot, 'folders' | 'files'>
export interface VaultState extends Records {
  schema: typeof schema
  scopeTombstones: NonNullable<StorageSnapshot['scopeTombstones']>
  folderKeys: Record<string, string>
}

type Row = FolderRecord | FileRecord
const common = ['id', 'name', 'sortOrder', 'createdAt', 'updatedAt', 'deletedAt']
const folderFields = [...common, 'parentId', 'color', 'encrypted', 'shareEnabled', 'sharedRoomId', 'escrow']
const fileFields = [...common, 'folderId', 'mimeType', 'size', 'checksum', 'version', 'starred']
export const folderPublication = ['lastCid', 'lastSavedAt', 'lastSharedAt']
export const filePublication = ['lastCid', 'lastShareCid']
const maxRecords = 50_000
const byId = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0
const text = (v: unknown): v is string => typeof v === 'string' && v.length <= 65_536
const safeId = (v: unknown): v is string => text(v) && v.length > 0 && !Object.hasOwn(Object.prototype, v) &&
  v !== 'prototype' && !/[\u0000-\u001f]/.test(v)
const only = (v: Record<string, unknown>, fields: string[]) => Object.keys(v).every(k => fields.includes(k))
const validDate = (v: unknown, ceiling: number): v is string => typeof v === 'string' && v.length === 24 &&
  Date.parse(v) >= 0 && Date.parse(v) <= ceiling && new Date(v).toISOString() === v
function invalid(): never { throw new Error(vaultText().invalid) }

function portable<T extends Row>(record: T, fields: string[]): T {
  const values = Object.fromEntries(fields.filter(k => Object.hasOwn(record, k)).map(k => [k, record[k as keyof T]]))
  const fieldVersions = Object.fromEntries(Object.entries(record.fieldVersions ?? {}).filter(([k]) => fields.includes(k)))
  // stampFolderPatch and stampFilePatch also advance updatedAt for publication-only edits.
  const updatedAt = Object.values(fieldVersions).reduce((at, stamp) => at > stamp.updatedAt ? at : stamp.updatedAt, record.createdAt)
  return { ...values, updatedAt, fieldVersions } as T
}

function projectRecords(records: Records): Records {
  return {
    folders: records.folders.map(f => portable(normalizeFolderVersions(f), folderFields)).sort(byId),
    files: records.files.map(f => portable(normalizeFileVersions(f), fileFields)).sort(byId),
  }
}

export function projectFolderKeys(folders: FolderRecord[], keys: Record<string, string>): Record<string, string> {
  return Object.fromEntries(folders.filter(f => Object.hasOwn(keys, f.id) && keys[f.id]?.trim()).map(f => [f.id, keys[f.id]]))
}

export function projectWorkspace(snapshot: StorageSnapshot, keys: Record<string, string>): VaultState {
  const records = projectRecords(snapshot)
  const scopeTombstones = (snapshot.scopeTombstones ?? []).map(s => ({
    scopeId: s.scopeId, ...projectRecords(s),
  })).sort((a, b) => a.scopeId < b.scopeId ? -1 : a.scopeId > b.scopeId ? 1 : 0)
  return { schema, ...records, scopeTombstones, folderKeys: projectFolderKeys(records.folders, keys) }
}

function validRecord(v: unknown, folder: boolean, ceiling: number): v is Row {
  const fields = folder ? folderFields : fileFields
  // Early v1 checkpoints included publication metadata. Validate it on input and omit it on export.
  const allowed = [...fields, ...(folder ? folderPublication : filePublication)]
  if (!isRecord(v) || !only(v, [...allowed, 'fieldVersions']) || !safeId(v.id) || !text(v.name) || !v.name ||
      !validDate(v.createdAt, ceiling) || !validDate(v.updatedAt, ceiling) ||
      ['deletedAt', 'lastSavedAt', 'lastSharedAt'].some(k => v[k] !== undefined && !validDate(v[k], ceiling)) ||
      ['lastCid', 'lastShareCid'].some(k => v[k] !== undefined && !text(v[k])) ||
      v.sortOrder !== undefined && !Number.isFinite(v.sortOrder) || !isRecord(v.fieldVersions)) return false
  const stamps = v.fieldVersions
  if (!only(stamps, allowed) || !Object.values(stamps).every(s => isRecord(s) && only(s, ['updatedAt', 'nodeId']) &&
      validDate(s.updatedAt, ceiling) && safeId(s.nodeId))) return false
  if (!fields.every(k => ['id', 'createdAt', 'updatedAt'].includes(k) || Object.hasOwn(stamps, k))) return false
  if (!folder) return safeId(v.folderId) && text(v.mimeType) && safeInt(v.size, 0) && safeInt(v.version, 1) &&
    typeof v.checksum === 'string' && HASH_RE.test(v.checksum) && typeof v.starred === 'boolean'
  const e = v.escrow
  return (v.parentId === null || safeId(v.parentId)) && ['teal', 'blue', 'amber', 'rose', 'slate'].includes(v.color as string) &&
    typeof v.shareEnabled === 'boolean' && typeof v.encrypted === 'boolean' &&
    (v.sharedRoomId === undefined || text(v.sharedRoomId)) &&
    (e === undefined || isRecord(e) && only(e, ['mode', 'room']) && (e.mode === 'custom'
      ? typeof e.room === 'string' && /^[A-Za-z0-9_./:-]{1,96}$/.test(e.room)
      : (e.mode === 'auto' || e.mode === 'off') && e.room === ''))
}

export function parseVaultState(value: unknown, now = Date.now()): VaultState {
  if (!isRecord(value) || value.schema !== schema || !only(value, ['schema', 'folders', 'files', 'scopeTombstones', 'folderKeys']) ||
      !Array.isArray(value.scopeTombstones) || value.scopeTombstones.length > maxRecords || !isRecord(value.folderKeys)) invalid()
  let remaining = maxRecords
  const ceiling = now + 366 * 86400000
  function records(v: Record<string, unknown>, deleted = false): Records {
    if (!Array.isArray(v.folders) || !Array.isArray(v.files)) invalid()
    remaining -= v.folders.length + v.files.length
    if (remaining < 0) invalid()
    const ids = new Set<string>()
    function row(raw: unknown, folder: boolean) {
      if (!validRecord(raw, folder, ceiling) || ids.has(raw.id) || deleted && !raw.deletedAt) invalid()
      ids.add(raw.id)
      return portable(raw, folder ? folderFields : fileFields)
    }
    return { folders: v.folders.map(f => row(f, true) as FolderRecord).sort(byId),
      files: v.files.map(f => row(f, false) as FileRecord).sort(byId) }
  }
  const main = records(value)
  const sizes = new Map<string, number>()
  for (const file of main.files) if (!file.deletedAt) {
    if (sizes.has(file.checksum) && sizes.get(file.checksum) !== file.size) invalid()
    sizes.set(file.checksum, file.size)
  }
  const ids = new Set<string>()
  const scopeTombstones = value.scopeTombstones.map(s => {
    if (!isRecord(s) || !only(s, ['scopeId', 'folders', 'files']) || !safeId(s.scopeId) || ids.has(s.scopeId)) invalid()
    ids.add(s.scopeId)
    return { scopeId: s.scopeId, ...records(s, true) }
  }).sort((a, b) => a.scopeId < b.scopeId ? -1 : a.scopeId > b.scopeId ? 1 : 0)
  const keys = Object.entries(value.folderKeys)
  if (keys.length > maxRecords || keys.some(([id, key]) => !safeId(id) || !text(key))) invalid()
  const folderIds = new Set(main.folders.map(f => f.id))
  return { schema, ...main, scopeTombstones, folderKeys: Object.fromEntries(
    keys.filter(([id, key]) => folderIds.has(id) && (key as string).trim())) as Record<string, string> }
}

// The peer CRDT keeps its first value on identical stamps. Checkpoints need a stable
// choice even for two edits from the same node in the same millisecond.
function resolveTies<T extends Row>(local: T[], remote: T[]): T[] {
  const others = new Map(remote.map(r => [r.id, r]))
  return local.map(a => {
    const b = others.get(a.id)
    if (!b || !a.fieldVersions) return a
    const fieldVersions = { ...a.fieldVersions }
    const row: T = { ...a, createdAt: a.createdAt < b.createdAt ? a.createdAt : b.createdAt, fieldVersions }
    for (const [field, stamp] of Object.entries(b.fieldVersions ?? {})) {
      const current = fieldVersions[field]
      if (['id', 'createdAt', 'updatedAt'].includes(field)) {
        if (!current || compareStamp(stamp, current) > 0) fieldVersions[field] = stamp
      } else if (current && compareStamp(stamp, current) === 0) {
        const k = field as keyof T
        if (a[k] === b[k] || b[k] === undefined) continue
        // A tied byte edit must keep the size of the winning checksum.
        const rank = (r: T) => field === 'size' && 'checksum' in r ? stableStringify([r.checksum, r.size]) : stableStringify(r[k])
        if (a[k] === undefined || rank(b) > rank(a)) row[k] = b[k]
      }
    }
    return row
  })
}

export function mergeWorkspaceRecords(local: VaultState, remote: VaultState): StorageSnapshot {
  const meta = { originNode: 'local', activity: [], clock: 0 }
  const ties = (a: Records, b: Records) => ({ folders: resolveTies(a.folders, b.folders), files: resolveTies(a.files, b.files) })
  const scopes = new Map(remote.scopeTombstones.map(s => [s.scopeId, s]))
  const left = { ...meta, ...ties(local, remote), scopeTombstones: local.scopeTombstones.map(s => {
    const other = scopes.get(s.scopeId)
    return other ? { scopeId: s.scopeId, ...ties(s, other) } : s
  }) }
  return mergeSnapshots(left, { ...meta, ...remote })
}

export function mergeVaultStates(local: VaultState, remote: VaultState): VaultState {
  const keys = mergeFolderKeys(local.folderKeys, remote.folderKeys)
  return parseVaultState(projectWorkspace(mergeWorkspaceRecords(local, remote), keys))
}
