export type VersionStamp = {
  updatedAt: string
  nodeId: string
}

export type FolderColor = 'teal' | 'blue' | 'amber' | 'rose' | 'slate'

export type FolderRecord = {
  id: string
  name: string
  parentId: string | null
  sortOrder?: number
  color: FolderColor
  encrypted: boolean
  shareEnabled: boolean
  sharedRoomId: string
  escrow?: { mode: 'auto' | 'custom' | 'off'; room: string }
  lastCid?: string
  lastSavedAt?: string
  lastSharedAt?: string
  deletedAt?: string
  createdAt: string
  updatedAt: string
  fieldVersions?: Record<string, VersionStamp>
}

export type FileRecord = {
  id: string
  folderId: string
  sortOrder?: number
  name: string
  mimeType: string
  size: number
  dataUrl?: string
  checksum: string
  version: number
  starred: boolean
  lastCid?: string
  lastShareCid?: string
  deletedAt?: string
  createdAt: string
  updatedAt: string
  fieldVersions?: Record<string, VersionStamp>
}

export type ActivityEntry = {
  id: string
  folderId?: string
  fileId?: string
  actorNodeId: string
  action: string
  detail: string
  at: string
}

export type StorageSnapshot = {
  folders: FolderRecord[]
  files: FileRecord[]
  activity: ActivityEntry[]
  // Source-share history for items that now live elsewhere in the workspace.
  scopeTombstones?: { scopeId: string; folders: FolderRecord[]; files: FileRecord[] }[]
  clock: number
  originNode: string
}

export type FolderBundle = {
  version: 1
  exportedAt: string
  originNode: string
  folder: FolderRecord
  folders?: FolderRecord[]
  files: FileRecord[]
}

export type FileBundle = {
  version: 1
  exportedAt: string
  originNode: string
  folder: FolderRecord
  file: FileRecord
}

export function makeId(prefix: string): string {
  const cryptoApi = globalThis.crypto
  if (typeof cryptoApi?.randomUUID === 'function') return `${prefix}-${cryptoApi.randomUUID()}`
  const bytes = new Uint8Array(8)
  if (typeof cryptoApi?.getRandomValues === 'function') cryptoApi.getRandomValues(bytes)
  else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256)
  return `${prefix}-${Date.now().toString(36)}-${[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

export function createInitialSnapshot(nodeId: string): StorageSnapshot {
  const now = new Date().toISOString()
  return {
    folders: [],
    files: [],
    activity: [
      {
        id: makeId('activity'),
        actorNodeId: nodeId,
        action: 'init',
        detail: 'TC Storage workspace created',
        at: now,
      },
    ],
    clock: 1,
    originNode: nodeId,
  }
}

export function makeFolder(options: {
  id?: string
  name: string
  parentId: string | null
  color: FolderColor
  roomId: string
  now: string
  nodeId: string
}): FolderRecord {
  const folder: FolderRecord = {
    id: options.id ?? makeId('folder'),
    name: options.name,
    parentId: options.parentId,
    sortOrder: Date.parse(options.now),
    color: options.color,
    encrypted: true,
    shareEnabled: false,
    sharedRoomId: options.roomId,
    createdAt: options.now,
    updatedAt: options.now,
  }
  return stampAll(folder, options.now, options.nodeId)
}

export function makeFileFromDataUrl(options: {
  id?: string
  folderId: string
  name: string
  mimeType: string
  size: number
  dataUrl: string
  checksum: string
  now: string
  nodeId: string
}): FileRecord {
  const file: FileRecord = {
    id: options.id ?? makeId('file'),
    folderId: options.folderId,
    sortOrder: Date.parse(options.now),
    name: options.name,
    mimeType: options.mimeType,
    size: options.size,
    dataUrl: options.dataUrl,
    checksum: options.checksum,
    version: 1,
    starred: false,
    createdAt: options.now,
    updatedAt: options.now,
  }
  return stampAll(file, options.now, options.nodeId)
}

export function touchSnapshot(snapshot: StorageSnapshot, originNode: string): StorageSnapshot {
  return { ...snapshot, clock: snapshot.clock + 1, originNode }
}

export function activeFolders(snapshot: StorageSnapshot): FolderRecord[] {
  return snapshot.folders.filter((folder) => !folder.deletedAt).sort(compareFoldersForDisplay)
}

export function activeFiles(snapshot: StorageSnapshot): FileRecord[] {
  return snapshot.files.filter((file) => !file.deletedAt).sort(compareFilesForDisplay)
}

export function filesInFolder(snapshot: StorageSnapshot, folderId: string): FileRecord[] {
  return activeFiles(snapshot)
    .filter((file) => file.folderId === folderId)
    .sort(compareFilesForDisplay)
}

export function childFolders(snapshot: StorageSnapshot, parentId: string | null): FolderRecord[] {
  return activeFolders(snapshot)
    .filter((folder) => folder.parentId === parentId)
    .sort(compareFoldersForDisplay)
}

export function compareFoldersForDisplay(a: FolderRecord, b: FolderRecord): number {
  return compareSortOrder(a, b) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
}

export function compareFilesForDisplay(a: FileRecord, b: FileRecord): number {
  return compareSortOrder(a, b) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
}

export function folderPath(snapshot: StorageSnapshot, folderId: string): FolderRecord[] {
  const folders = activeFolders(snapshot)
  const path: FolderRecord[] = []
  const visited = new Set<string>()
  let current = folders.find((folder) => folder.id === folderId)
  while (current) {
    if (visited.has(current.id)) break
    visited.add(current.id)
    path.unshift(current)
    current = current.parentId ? folders.find((folder) => folder.id === current?.parentId) : undefined
  }
  return path
}

export function addActivity(
  snapshot: StorageSnapshot,
  entry: Omit<ActivityEntry, 'id' | 'at'>,
  at = new Date().toISOString(),
): StorageSnapshot {
  const activity = [{ ...entry, id: makeId('activity'), at }, ...snapshot.activity].slice(0, 40)
  return { ...snapshot, activity }
}

// A peer that never received a deletion and syncs after its tombstone was pruned locally can
// resurrect the item (mergeSnapshots treats an unseen id as new). 90 days keeps that rare while
// bounding snapshot growth from tombstones that nothing else ever prunes.
export const tombstoneRetentionDays = 90

// Drops file/folder records whose deletedAt is older than the retention window. Records without
// deletedAt, and records with an unparseable deletedAt, are always kept (conservative by design).
// Never mutates the input snapshot.
export function compactSnapshotTombstones(
  snapshot: StorageSnapshot,
  now: number,
  retentionDays: number = tombstoneRetentionDays,
): StorageSnapshot {
  const cutoff = now - retentionDays * 24 * 60 * 60 * 1000
  const protectedIds = escrowProtectedFolderIds(snapshot)
  return {
    ...snapshot,
    folders: snapshot.folders.filter((folder) => protectedIds.has(folder.id) || !isStaleTombstone(folder.deletedAt, cutoff)),
    files: snapshot.files.filter((file) => protectedIds.has(file.folderId) || !isStaleTombstone(file.deletedAt, cutoff)),
    ...(snapshot.scopeTombstones && { scopeTombstones: snapshot.scopeTombstones.map((scope) => protectedIds.has(scope.scopeId) ? scope : { ...scope, folders: scope.folders.filter((f) => !isStaleTombstone(f.deletedAt, cutoff)), files: scope.files.filter((f) => !isStaleTombstone(f.deletedAt, cutoff)) }) }),
  }
}

// Emergency, local-persistence-only measure: drops every soft-deleted record regardless of age.
// Intended for a serialized copy when even trimmed activity cannot fit in remaining quota; callers
// must keep using the untouched in-memory snapshot so sync/merge tombstones are not lost.
export function dropAllTombstones(snapshot: StorageSnapshot): StorageSnapshot {
  const protectedIds = escrowProtectedFolderIds(snapshot)
  return {
    ...snapshot,
    folders: snapshot.folders.filter((folder) => protectedIds.has(folder.id) || !folder.deletedAt),
    files: snapshot.files.filter((file) => protectedIds.has(file.folderId) || !file.deletedAt),
    ...(snapshot.scopeTombstones && { scopeTombstones: snapshot.scopeTombstones.filter((scope) => protectedIds.has(scope.scopeId)) }),
  }
}

function isStaleTombstone(deletedAt: string | undefined, cutoff: number): boolean {
  if (!deletedAt) return false
  const parsed = Date.parse(deletedAt)
  if (Number.isNaN(parsed)) return false
  return parsed < cutoff
}

export const fileContentIdentity = (file: Pick<FileRecord, 'id' | 'checksum' | 'size'>): string =>
  JSON.stringify([file.id, file.checksum, file.size])

export function sameFileContent(left: FileRecord, right: FileRecord): boolean {
  return fileContentIdentity(left) === fileContentIdentity(right)
}

// CID publication must not attach an upload from a former placement or content revision.
export function canApplyFileCid(current: FileRecord, uploaded: FileRecord): boolean {
  return !current.deletedAt && !uploaded.deletedAt && sameFileContent(current, uploaded) &&
    current.folderId === uploaded.folderId && current.version === uploaded.version
}

export function escrowProtectedFolderIds(snapshot: StorageSnapshot): Set<string> {
  const ids = new Set(snapshot.folders.filter((f) => f.shareEnabled && f.escrow?.mode !== 'off').map((f) => f.id))
  let changed = true
  while (changed) {
    changed = false
    for (const f of snapshot.folders) if (f.parentId && ids.has(f.parentId) && !ids.has(f.id)) {
      ids.add(f.id)
      changed = true
    }
  }
  return ids
}

export function stripFileContent(file: FileRecord): FileRecord {
  const { dataUrl: _dataUrl, fieldVersions, ...rest } = file
  if (!fieldVersions?.dataUrl) return fieldVersions ? { ...rest, fieldVersions } : rest
  const { dataUrl: _dataUrlVersion, ...versions } = fieldVersions
  return { ...rest, fieldVersions: versions }
}

export function stripSnapshotFileContent(snapshot: StorageSnapshot): StorageSnapshot {
  return { ...snapshot, files: snapshot.files.map(stripFileContent), ...(snapshot.scopeTombstones && { scopeTombstones: snapshot.scopeTombstones.map((scope) => ({ ...scope, files: scope.files.map(stripFileContent) })) }) }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let size = bytes / 1024
  let index = 0
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index += 1
  }
  return `${size.toFixed(size >= 10 ? 0 : 1)} ${units[index]}`
}

function stampAll<T extends { fieldVersions?: Record<string, VersionStamp>; updatedAt: string }>(
  record: T,
  updatedAt: string,
  nodeId: string,
): T {
  const fieldVersions: Record<string, VersionStamp> = {}
  for (const key of Object.keys(record)) {
    if (key !== 'fieldVersions') fieldVersions[key] = { updatedAt, nodeId }
  }
  return { ...record, fieldVersions }
}

export function compareSortOrder(a: { sortOrder?: number; createdAt: string }, b: { sortOrder?: number; createdAt: string }): number {
  const left = Number.isFinite(a.sortOrder) ? a.sortOrder as number : 0
  const right = Number.isFinite(b.sortOrder) ? b.sortOrder as number : 0
  return left - right
}
