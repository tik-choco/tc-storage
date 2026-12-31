import { decryptJson, encryptJson, type EncryptedPayload } from '../crypto/crypto.js'
import { loadStoredDidIdentity } from '../crypto/didIdentity.js'
import { sharedDidIdentityKvKey, type SharedIdentityStore } from '../crypto/sharedDidIdentity.js'
import { stripFileContent, type FileBundle, type FileRecord, type FolderBundle, type FolderRecord } from './domain.js'
import { readLocalFile } from './localBlocks.js'
import { deleteSharedRecord } from './sharedRecordBlocks.js'
import { describeError } from '../util/errors.js'
import { debugInfo, debugWarn } from '../util/logging.js'

type MistModule = typeof import('@tik-choco/mistlib')
type NavigatorWithOpfs = Navigator & {
  storage?: StorageManager & {
    getDirectory?: () => Promise<unknown>
  }
}
type MistConfigBridge = {
  get_config: () => string
  set_config: (data: string) => boolean
}
type MistRuntimeController = Pick<MistModule, 'init_with_config'>
export type MistRuntimeSettings = {
  nodeId?: string
}
type StoredBundleKind = 'file' | 'folder'
/** Retrieval and decryption are separate, individually slow steps of one storage_get; callers that
 * show import progress need to tell them apart, and only this module can see the boundary. */
export type StoredBundleLoadPhase = 'fetching' | 'decrypting'
export type LoadEncryptedBundleOptions = {
  onPhase?: (phase: StoredBundleLoadPhase) => void
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()
export const mistStorageMaxCapacityMb = 256 * 1024
/**
 * Nostr signaling discovery namespace shared by every tik-choco app: two
 * peers only find each other when both `inviteSalt` and `inviteCode` match,
 * so this MUST equal `MIST_INVITE_SALT`/`MIST_INVITE_CODE` in
 * protocol/docs/data-contracts/reference/mistSignaling.ts exactly, or this
 * app silently splits into its own empty-room island. Duplicated here (not
 * imported) because this app uses @tik-choco/mistlib directly instead of
 * going through the shared wrapper package, and is
 * not one of the apps protocol/scripts/sync-vendored.mjs distributes
 * mistSignaling.ts to -- so there is no automated drift check on this pair.
 */
const mistInviteSalt = 'tik-choco-v1'
const mistInviteCode = 'tik-choco-public-v1'
const verifyStorageAddEnabled =
  typeof import.meta.env !== 'undefined' &&
  import.meta.env.VITE_VERIFY_MIST_STORAGE === 'true'
let mistModulePromise: Promise<MistModule> | undefined
let mistRuntimeInitKey = ''
let fallbackRuntimeNodeId = ''

function storageLog(message: string, details?: Record<string, unknown>): void {
  debugInfo('mist-storage', message, details)
}

function storageWarn(message: string, details?: Record<string, unknown>): void {
  debugWarn('mist-storage', message, details)
}

export async function loadMistModule(options: { guest?: boolean } = {}): Promise<MistModule> {
  if (!mistModulePromise) {
    storageLog('loading mistlib wasm module')
    mistModulePromise = import('@tik-choco/mistlib').then(async (module) => {
      if (options.guest) {
        // The Vite bridge transform disables native OPFS before any WASM code
        // can run. Do not silently fall back to a storage-capable runtime.
        const disable = (module as MistModule & { disableMistOpfsForGuest?: () => void }).disableMistOpfsForGuest
        if (!disable) throw new Error('Guest mist storage isolation unavailable')
        disable()
      }
      await module.default()
      if (!options.guest) configureMistStorageCapacity(module)
      storageLog('mistlib wasm module initialized', storageContextDetails())
      return module
    })
  }
  return mistModulePromise
}

export function configureMistStorageCapacity(mist: MistConfigBridge, capacityMb = mistStorageMaxCapacityMb): boolean {
  try {
    const config = parseMistConfig(mist.get_config())
    const nextConfig = { ...config, storageMaxCapacityMb: capacityMb }
    const configured = mist.set_config(JSON.stringify(nextConfig))
    if (!configured) storageWarn('mistlib storage capacity config was rejected', { capacityMb })
    else storageLog('mistlib storage capacity configured', { capacityMb })
    return configured
  } catch (error) {
    storageWarn('mistlib storage capacity config failed', { capacityMb, error: describeStorageError(error) })
    return false
  }
}

export function ensureMistRuntimeInitialized(
  mist: MistRuntimeController,
  settings: MistRuntimeSettings = {},
  options: { force?: boolean; reason?: string; guest?: boolean } = {},
): void {
  // Guest startup must never fall back to a persisted node identity.
  if (options.guest && !settings.nodeId?.trim()) throw new Error('Handoff identity unavailable')
  const runtime = normalizeMistRuntimeSettings(settings)
  const initKey = runtime.nodeId
  if (!options.force && mistRuntimeInitKey === initKey) return
  const reason = options.reason ?? 'storage'
  // Both branches below cost this node the identity its peers already know: mistlib mints a fresh
  // signaling keypair per init, and a peer that still holds the old pubkey for this node id rejects
  // the new one. Neither should happen on a healthy page, so make them visible.
  if (mistRuntimeInitKey && mistRuntimeInitKey !== initKey) {
    storageWarn('mist runtime node id changed mid-session', { reason, previous: shortRuntimeValue(mistRuntimeInitKey), next: shortRuntimeValue(runtime.nodeId) })
  } else if (mistRuntimeInitKey) {
    storageWarn('mist runtime re-initialized for the same node id; peers must re-learn this node', { reason, nodeId: shortRuntimeValue(runtime.nodeId) })
  }
  storageLog('mist runtime init start', { reason, force: Boolean(options.force), nodeId: shortRuntimeValue(runtime.nodeId) })
  const initialized = mist.init_with_config(runtime.nodeId, JSON.stringify({ ...(options.guest ? { storageSpatialDecayEnabled: false } : {}), signaling: { mode: 'nostr', nostr: { relays: [], inviteSalt: mistInviteSalt, inviteCode: mistInviteCode } } }))
  if (!initialized) {
    // Marking a failed init as done would make every later storage_get fail with no path to
    // recovery (the init is skipped for the same node id); reset instead so the next call retries.
    mistRuntimeInitKey = ''
    storageWarn('mist runtime init failed', { reason, nodeId: shortRuntimeValue(runtime.nodeId) })
    throw new Error('mistlibランタイムを初期化できませんでした')
  }
  mistRuntimeInitKey = initKey
  storageLog('mist runtime init complete', { reason, nodeId: shortRuntimeValue(runtime.nodeId) })
}

function parseMistConfig(raw: string): Record<string, unknown> {
  const parsed = JSON.parse(raw) as unknown
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
}

async function storeEncryptedBundle(options: {
  kind: StoredBundleKind
  name: string
  bundle: FileBundle | FolderBundle
  passphrase: string
  runtimeNodeId: string
  details: Record<string, unknown>
}): Promise<string> {
  assertMistStorageAvailable()
  const mist = await loadMistModule()
  ensureMistRuntimeInitialized(mist, { nodeId: options.runtimeNodeId })
  const encrypted = await encryptJson(options.bundle, options.passphrase)
  const bytes = encoder.encode(JSON.stringify(encrypted))
  const details = { name: options.name, ...options.details, bytes: bytes.byteLength }
  storageLog(`storage_add ${options.kind} start`, details)
  try {
    const cid = await mist.storage_add_pinned(options.name, bytes)
    storageLog(`storage_add ${options.kind} complete`, { ...details, cid })
    await verifyStorageAdd(mist, options.kind, cid, details)
    return cid
  } catch (error) {
    storageWarn(`storage_add ${options.kind} failed`, { ...details, error: describeStorageError(error), ...storageContextDetails() })
    throw error
  }
}

export async function saveEncryptedFolderToMist(options: {
  folder: FolderRecord
  folders?: FolderRecord[]
  files: FileRecord[]
  passphrase: string
  originNode: string
  runtimeNodeId?: string
}): Promise<string> {
  const rootFolder = { ...options.folder, parentId: null }
  const folders = options.folders?.map((folder) => (folder.id === options.folder.id ? rootFolder : folder))
  const bundle: FolderBundle = {
    version: 1,
    exportedAt: new Date().toISOString(),
    originNode: options.originNode,
    folder: rootFolder,
    folders,
    files: options.files.map(stripFileContent),
  }
  return storeEncryptedBundle({
    kind: 'folder',
    name: `${options.folder.id}.tc-folder.enc.json`,
    bundle,
    passphrase: options.passphrase,
    runtimeNodeId: options.runtimeNodeId ?? options.originNode,
    details: {
      folderId: options.folder.id,
      folderName: options.folder.name,
      fileCount: options.files.length,
      fileCidCount: options.files.filter((file) => Boolean(file.lastCid)).length,
    },
  })
}

export async function saveEncryptedFileToMist(options: {
  folder: FolderRecord
  file: FileRecord
  passphrase: string
  originNode: string
  runtimeNodeId?: string
}): Promise<string> {
  assertMistStorageAvailable()
  if (!options.file.dataUrl) throw new Error(`${options.file.name} の本文がローカルにありません。CIDから取得してから保存してください。`)
  const bundle: FileBundle = {
    version: 1,
    exportedAt: new Date().toISOString(),
    originNode: options.originNode,
    folder: options.folder,
    file: options.file,
  }
  return storeEncryptedBundle({
    kind: 'file',
    name: `${options.file.id}.tc-file.enc.json`,
    bundle,
    passphrase: options.passphrase,
    runtimeNodeId: options.runtimeNodeId ?? options.originNode,
    details: {
      folderId: options.folder.id,
      folderName: options.folder.name,
      fileId: options.file.id,
      fileName: options.file.name,
      mimeType: options.file.mimeType,
      size: options.file.size,
      checksum: options.file.checksum,
    },
  })
}

async function loadEncryptedBundle<T>(
  kind: StoredBundleKind,
  cid: string,
  passphrase: string,
  runtime: MistRuntimeSettings,
  summarize: (bundle: T) => Record<string, unknown>,
  options: LoadEncryptedBundleOptions = {},
): Promise<T> {
  assertMistStorageAvailable()
  const mist = await loadMistModule()
  ensureMistRuntimeInitialized(mist, runtime)
  const normalizedCid = cid.trim()
  storageLog(`storage_get ${kind} start`, { cid: normalizedCid })
  try {
    options.onPhase?.('fetching')
    const bytes = await loadStoredBytes(mist, kind, normalizedCid)
    const encrypted = parseEncryptedPayload(bytes, kind, normalizedCid)
    options.onPhase?.('decrypting')
    const bundle = await decryptEncryptedPayload<T>(encrypted, passphrase, kind, normalizedCid)
    storageLog(`storage_get ${kind} decrypted`, { cid: normalizedCid, ...summarize(bundle) })
    return bundle
  } catch (error) {
    storageWarn(`storage_get ${kind} failed`, { cid: normalizedCid, error: describeStorageError(error), ...storageContextDetails() })
    throw error
  }
}

export function loadEncryptedFolderFromMist(cid: string, passphrase: string, runtime: MistRuntimeSettings = {}, options: LoadEncryptedBundleOptions = {}): Promise<FolderBundle> {
  return loadEncryptedBundle<FolderBundle>('folder', cid, passphrase, runtime, (bundle) => ({
    folderId: bundle.folder.id,
    folderName: bundle.folder.name,
    fileCount: bundle.files.length,
    fileCidCount: bundle.files.filter((file) => Boolean(file.lastCid)).length,
    fileDataUrlCount: bundle.files.filter((file) => Boolean(file.dataUrl)).length,
    originNode: bundle.originNode,
  }), options)
}

export function loadEncryptedFileFromMist(cid: string, passphrase: string, runtime: MistRuntimeSettings = {}, options: LoadEncryptedBundleOptions = {}): Promise<FileBundle> {
  return loadEncryptedBundle<FileBundle>('file', cid, passphrase, runtime, (bundle) => ({
    folderId: bundle.folder.id,
    folderName: bundle.folder.name,
    fileId: bundle.file.id,
    fileName: bundle.file.name,
    mimeType: bundle.file.mimeType,
    size: bundle.file.size,
    checksum: bundle.file.checksum,
    hasDataUrl: Boolean(bundle.file.dataUrl),
    originNode: bundle.originNode,
  }), options)
}

/**
 * Storage for the shared DID identity record, which holds the private key: device-local only, so it
 * must never go through storage_add/storage_get. Works before the runtime has a node id, and must not
 * initialize it, because the node id is what this record decides on a new install.
 */
export function createSharedIdentityStore(
  loadKv: () => Promise<Pick<MistModule, 'storage_kv_get' | 'storage_kv_set'>> = loadMistModule,
): SharedIdentityStore {
  return {
    readRecord: async () => (await (await loadKv()).storage_kv_get(sharedDidIdentityKvKey)) ?? undefined,
    writeRecord: async (bytes) => (await loadKv()).storage_kv_set(sharedDidIdentityKvKey, bytes),
    readLegacyFile: readLocalFile,
    deleteLegacyRecord: deleteSharedRecord,
  }
}

export function assertMistStorageAvailable(): void {
  const navigatorValue = globalThis.navigator as NavigatorWithOpfs | undefined
  if (typeof navigatorValue?.storage?.getDirectory === 'function') return
  throw new Error(mistStorageUnavailableMessage())
}

function mistStorageUnavailableMessage(): string {
  const locationValue = globalThis.location
  const localhostUrl =
    locationValue?.protocol === 'http:' && locationValue.port && locationValue.hostname !== 'localhost'
      ? ` http://localhost:${locationValue.port}${locationValue.pathname}${locationValue.search}${locationValue.hash} を同じ端末で開くか、`
      : ' '
  return `mistlib保存にはOPFSが必要です。現在のブラウザURLでは navigator.storage.getDirectory が利用できません。${localhostUrl}HTTPSで開いてください。`
}

function describeStorageError(error: unknown): string {
  return describeError(error, 'unknown storage error')
}

async function loadStoredBytes(mist: Pick<MistModule, 'storage_get'>, kind: StoredBundleKind, cid: string): Promise<Uint8Array> {
  try {
    const bytes = await mist.storage_get(cid)
    storageLog(`storage_get ${kind} complete`, { cid, bytes: bytes.byteLength })
    return bytes
  } catch (error) {
    const message = describeStorageError(error)
    storageWarn(`storage_get ${kind} retrieval failed`, { cid, error: message, ...storageContextDetails() })
    throw new Error(`storage_get ${kind} retrieval failed: ${message}`)
  }
}

function parseEncryptedPayload(bytes: Uint8Array, kind: StoredBundleKind, cid: string): EncryptedPayload {
  const text = decoder.decode(bytes)
  try {
    return JSON.parse(text) as EncryptedPayload
  } catch (error) {
    const message = describeStorageError(error)
    storageWarn(`storage_get ${kind} parse failed`, { cid, bytes: bytes.byteLength, textPrefix: text.slice(0, 32), error: message, ...storageContextDetails() })
    throw new Error(`保存データJSONを解析できませんでした (${kind}): ${message}`)
  }
}

function normalizeMistRuntimeSettings(settings: MistRuntimeSettings): Required<MistRuntimeSettings> {
  return {
    nodeId: settings.nodeId?.trim() || storedRuntimeNodeId() || createFallbackRuntimeNodeId(),
  }
}

/** The node id a caller that passed none should fall back to. The stored DID comes first because it
 * is what p2p initializes the runtime with: picking anything else here would initialize mistlib
 * under a second node id whenever a storage call wins the race against settings/DID load, and the
 * later p2p init would then have to tear that identity down mid-session. */
function storedRuntimeNodeId(): string {
  try {
    const did = loadStoredDidIdentity()?.did.trim()
    if (did) return did
  } catch {
    // localStorage unavailable (or an unreadable identity record): fall through to the legacy id.
  }
  try {
    return globalThis.localStorage?.getItem('tc-storage-node-id-v1')?.trim() ?? ''
  } catch {
    return ''
  }
}

function createFallbackRuntimeNodeId(): string {
  if (fallbackRuntimeNodeId) return fallbackRuntimeNodeId
  const cryptoApi = globalThis.crypto
  fallbackRuntimeNodeId = typeof cryptoApi?.randomUUID === 'function'
    ? `node-${cryptoApi.randomUUID()}`
    : `node-${Math.random().toString(36).slice(2, 10)}`
  return fallbackRuntimeNodeId
}

function shortRuntimeValue(value: string): string {
  return value.length > 22 ? `${value.slice(0, 12)}...${value.slice(-6)}` : value
}

async function decryptEncryptedPayload<T>(encrypted: EncryptedPayload, passphrase: string, kind: StoredBundleKind, cid: string): Promise<T> {
  try {
    return await decryptJson<T>(encrypted, passphrase)
  } catch (error) {
    const message = describeStorageError(error)
    storageWarn(`storage_get ${kind} decrypt failed`, { cid, error: message, ...storageContextDetails() })
    throw new Error(`保存データを復号できませんでした (${kind}): ${message}`)
  }
}

async function verifyStorageAdd(mist: Pick<MistModule, 'storage_get'>, kind: 'file' | 'folder', cid: string, details: Record<string, unknown>): Promise<void> {
  if (!verifyStorageAddEnabled) return
  storageLog('storage_add verify start', { kind, cid, ...details })
  try {
    const bytes = await mist.storage_get(cid)
    storageLog('storage_add verify complete', { kind, cid, bytes: bytes.byteLength, ...details })
  } catch (error) {
    storageWarn('storage_add verify failed', { kind, cid, error: describeStorageError(error), ...details, ...storageContextDetails() })
  }
}

function storageContextDetails(): Record<string, unknown> {
  const locationValue = globalThis.location
  const navigatorValue = globalThis.navigator as NavigatorWithOpfs | undefined
  return {
    origin: locationValue?.origin,
    pathname: locationValue?.pathname,
    isSecureContext: globalThis.isSecureContext,
    hasOpfs: typeof navigatorValue?.storage?.getDirectory === 'function',
    verifyStorageAdd: verifyStorageAddEnabled,
  }
}
