import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { FolderEscrowController } from './folderEscrowController.js'
import { useFolderEscrow } from './useFolderEscrow.js'
import { empty } from '../escrow/contentPackGcHarness.js'
import { stampFolderPatch } from '../storage/crdt.js'
import type { StorageSnapshot } from '../storage/domain.js'
import { applyWorkspace } from '../vault/adapter.js'
import { projectWorkspace } from '../vault/state.js'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it.each(['off', 'auto'] as const)('keeps the enabled inner share after a vault merge with outer backup %s', async outerMode => {
  vi.stubGlobal('document', {})
  vi.stubGlobal('window', new EventTarget())
  // Only the controller lifecycle matters here. Keep the hook, its effects and their cleanup real.
  const start = vi.spyOn(FolderEscrowController.prototype, 'start').mockResolvedValue()
  vi.spyOn(FolderEscrowController.prototype, 'observe').mockImplementation(() => {})
  const dispose = vi.spyOn(FolderEscrowController.prototype, 'dispose')
  const base = empty()
  const outer = { ...base.folders[0], escrow: { mode: outerMode, room: '' } }
  const inner = { ...outer, id: 'inner', name: 'Inner', shareEnabled: false, escrow: undefined }
  const at = '2026-10-13T10:00:00.000Z'
  const shared = stampFolderPatch(inner, { shareEnabled: true, escrow: { mode: 'custom', room: 'inner-backup' } }, at, 'owner')
  const local = { ...base, folders: [outer, shared] }
  const moved = stampFolderPatch(inner, { parentId: outer.id }, at, 'mover')
  const merged = applyWorkspace(local, projectWorkspace({ ...base, folders: [outer, moved] }, {}))
  expect(merged.folders.find(f => f.id === 'inner')).toMatchObject({
    parentId: outer.id, shareEnabled: true, escrow: { mode: 'custom', room: 'inner-backup' },
  })

  const options = { connected: true, folderKeys: { root: 'outer-key', inner: 'inner-key' },
    roomIds: ['app-room'], pendingShares: [], nodeId: 'owner', setSnapshot: vi.fn(), ensureFileContent: vi.fn() }
  function Workspace({ snapshot }: { snapshot: StorageSnapshot }) {
    useFolderEscrow({ ...options, snapshot })
    return null
  }
  const root = { firstChild: null } as unknown as Element
  try {
    await act(() => render(h(Workspace, { snapshot: local }), root))
    const started = () => start.mock.instances.filter((c): c is FolderEscrowController => c instanceof FolderEscrowController)
    const innerController = started().find(c => c.view.mode === 'custom')
    expect(innerController).toBeDefined()
    await act(() => render(h(Workspace, { snapshot: merged }), root))
    const active = started().filter(c => !dispose.mock.instances.includes(c))
    expect(active).toContain(innerController)
  } finally { await act(() => render(null, root)) }
})
