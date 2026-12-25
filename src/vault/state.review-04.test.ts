import { expect, it, vi } from 'vitest'
import { createVault, generateVaultCode, saveSettings } from '@tik-choco/mistvault'
import { empty, file } from '../escrow/contentPackGcHarness.js'
import { EscrowTestServer } from '../escrow/storageTestTransport.js'
import { applyWorkspace, createVaultAdapter } from './adapter.js'
import { registerVaultHost, type VaultHost } from './host.js'
import { parseVaultState, projectWorkspace } from './state.js'

function device(): Storage {
  const data = new Map<string, string>()
  return { getItem: k => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v) },
    removeItem: k => { data.delete(k) }, clear: () => data.clear(),
    key: n => [...data.keys()][n] ?? null, get length() { return data.size } }
}

it('can restore a checkpoint it reported saved for a locally accepted folder name', async () => {
  const workspace = empty()
  // confirmCreateFolder accepts any nonempty, unique trimmed name.
  workspace.folders[0].name = 'Notes '.repeat(683).trim()
  const server = new EscrowTestServer()
  const code = generateVaultCode()
  const connect = (initial: typeof workspace) => {
    const storage = device()
    saveSettings({ v: 1, mode: 'auto', room: '', rev: 0, code }, storage)
    const host: VaultHost = { getSnapshot: () => initial,
      snapshot: () => projectWorkspace(initial, {}),
      applyWorkspace: (next) => { initial = applyWorkspace(initial, next) },
      appRooms: () => [], readFileBytes: vi.fn(), mayHaveFileBytes: () => false, hasFileBytes: vi.fn(), installFileBytes: vi.fn() }
    const off = registerVaultHost(host)
    const vault = createVault({ adapter: createVaultAdapter(), storage, transport: () => server.transport() })
    return { vault, host, stop() { vault.dispose(); off() } }
  }
  const writer = connect(workspace)
  try {
    await writer.vault.saveNow()
    expect(writer.vault.getView().lastSeq).toBe(1)
  } finally { writer.stop() }
  const reader = connect({ ...workspace, folders: [] })
  try {
    await reader.vault.restoreNow()
    expect(reader.host.getSnapshot().folders.map(f => f.id), reader.vault.getView().error ?? 'restore').toEqual(['root'])
    expect(reader.host.getSnapshot().folders[0].name).toBe(workspace.folders[0].name)
  } finally { reader.stop() }
})

it('round trips locally accepted metadata and passphrases without truncation', async () => {
  const workspace = empty()
  workspace.folders[0].sharedRoomId = 'r'.repeat(513)
  workspace.files = [{ ...await file(Uint8Array.of(1)), mimeType: 'text/' + 'x'.repeat(512), lastCid: '' }]
  const folderKeys = { root: 'k'.repeat(1025) }
  const snapshot = projectWorkspace(workspace, folderKeys)
  const restored = parseVaultState(JSON.parse(JSON.stringify(snapshot)))
  expect(restored).toEqual(snapshot)
  expect(restored.folderKeys).toEqual(folderKeys)
  expect(restored.files[0].mimeType).toBe(workspace.files[0].mimeType)
  expect(restored.files[0].lastCid).toBeUndefined()
})
