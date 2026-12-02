import { vaultMessage } from '@tik-choco/mistvault'
import { beforeEach, expect, it, vi } from 'vitest'
import { Fragment, type VNode } from 'preact'
import type { FolderEscrowView } from '../app/folderEscrowController'
import { FolderEscrowSettings } from '../components/FolderEscrowSettings'
import { makeFolder } from '../storage/domain'
import { copyToClipboard } from '../util/clipboard'
import { customEscrowRoomError, escrowAppRooms } from './appRooms'
import { escrowMessages } from './i18n'

const hooks = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0 }))
vi.mock('preact/hooks', async importOriginal => ({
  ...await importOriginal<typeof import('preact/hooks')>(),
  useEffect: () => {},
  useId: () => 'folder-vault',
  useState: (initial: unknown) => {
    const index = hooks.cursor++
    if (!(index in hooks.values)) hooks.values[index] = initial
    return [hooks.values[index], (next: unknown) => { hooks.values[index] = next }]
  },
}))
vi.mock('../util/clipboard', () => ({ copyToClipboard: vi.fn().mockResolvedValue(true) }))
beforeEach(() => { hooks.values = []; hooks.cursor = 0; vi.clearAllMocks() })
const folder = () => makeFolder({ id: 'root', name: 'Root', parentId: null, color: 'teal', roomId: 'folder-room', now: '2026-10-12T00:00:00.000Z', nodeId: 'node-a' })
const view = (overrides: Partial<FolderEscrowView> = {}): FolderEscrowView => ({
  mode: 'auto', room: 'vault-room', status: 'searching', providerSeen: false, savedAt: 0,
  protectedFiles: 0, totalFiles: 5, omittedFiles: 0, retiredCount: 0, slotsInUse: 0,
  ...overrides,
})
function nodes(value: unknown): VNode<any>[] {
  if (Array.isArray(value)) return value.flatMap(nodes)
  if (!value || typeof value !== 'object' || !('props' in value)) return []
  const node = value as VNode<any>
  if (typeof node.type === 'function' && node.type !== Fragment) {
    return [node, ...nodes((node.type as (props: unknown) => VNode)(node.props))]
  }
  return [node, ...nodes(node.props.children)]
}
function render(overrides: Partial<Parameters<typeof FolderEscrowSettings>[0]> = {}) {
  hooks.cursor = 0
  return nodes(FolderEscrowSettings({ folder: folder(), appRoomIds: ['folder-room'], onChange: vi.fn(), ...overrides }))
}
const button = (tree: VNode<any>[], label: string) =>
  tree.find(node => node.type === 'button' && node.props.children === label)
const t = escrowMessages()
it('includes home, joined and all retained shared folder IDs, with exact case-sensitive comparison', () => {
  const folders = [folder(), { ...folder(), sharedRoomId: 'unjoined-room', shareEnabled: false }]
  const rooms = escrowAppRooms(['home-room', 'joined-room', 'home-room'], folders)
  expect(rooms).toEqual(['folder-room', 'home-room', 'joined-room', 'unjoined-room'])
  expect(customEscrowRoomError('Home-room', rooms)).toBeUndefined()
  expect(customEscrowRoomError('bad room', rooms)).toBe('invalidRoom')
})
it.each(['home-room', 'joined-room', 'folder-room', 'unjoined-room'])(
  'Custom UI rejects collision with %s and shows a clear reason', room => {
    const onChange = vi.fn()
    const props = {
      folder: { ...folder(), escrow: { mode: 'custom' as const, room } },
      appRoomIds: escrowAppRooms(['home-room', 'joined-room'], [folder(), { ...folder(), sharedRoomId: 'unjoined-room' }]),
      onChange,
    }
    button(render(props), t.apply)!.props.onClick()
    expect(onChange).not.toHaveBeenCalled()
    expect(render(props).find(node => node.props.role === 'alert')?.props.children).toBe(t.roomCollision)
  },
)
it('Custom UI accepts a separate valid room', () => {
  const onChange = vi.fn()
  const tree = render({ folder: { ...folder(), escrow: { mode: 'custom', room: 'escrow-room' } }, onChange })
  button(tree, t.apply)!.props.onClick()
  expect(onChange).toHaveBeenCalledWith({ mode: 'custom', room: 'escrow-room' })
})
it.each(['en', 'ja', 'zh-CN', 'zh-TW'])('provides the room collision message in %s', locale => {
  expect(escrowMessages(locale).roomCollision).toBeTruthy()
})

it.each([
  ['en-US', 'Distributed vault for this shared folder'],
  ['ja-JP', '共有フォルダーの分散保管庫'],
  ['zh-Hans-SG', '共享文件夹分布式保管库'],
  ['zh-Hant-HK', '共享資料夾分散式保管庫'],
  ['zh-MO', '共享資料夾分散式保管庫'],
])('uses the VaultPanel locale rules for %s', (locale, title) => {
  expect(escrowMessages(locale).title).toBe(title)
})

it('shows a numbered first-time guide with room and command copy actions', () => {
  const tree = render({ view: view() })
  expect(tree.filter(node => node.type === 'li')).toHaveLength(3)
  expect(tree.find(node => node.type === 'strong' && node.props.children === t.searching)).toBeDefined()
  expect(tree.find(node => node.type === 'h3')?.props.children).toBe(t.setup)
  button(tree, t.copyRoom)!.props.onClick()
  button(tree, t.copyCommand)!.props.onClick()
  expect(vi.mocked(copyToClipboard).mock.calls).toEqual([['vault-room'], ['mistl escrow rooms add vault-room']])
})

it('keeps setup available in a collapsed disclosure once this room has seen a node', () => {
  const tree = render({ view: view({ providerSeen: true }) })
  expect(tree.some(node => node.type === 'h3' && node.props.children === t.setup)).toBe(false)
  const disclosure = tree.find(node => node.type === 'details' && nodes(node).some(
    child => child.type === 'summary' && child.props.children === t.setupAnother,
  ))
  expect(disclosure).toBeDefined()
  expect(disclosure?.props.open).toBeFalsy()
})

it('reports a partial backup, keeps the warning visible and groups counters under Details', () => {
  const tree = render({ view: view({
    status: 'saved-with-omissions', providerSeen: true, savedAt: Date.now() - 12 * 60000,
    omittedFiles: 1, protectedFiles: 4, slotsInUse: 3, retiredCount: 2,
  }) })
  expect(tree.find(node => node.props.role === 'status')?.props['data-state']).toBe('saved-with-omissions')
  expect(tree.find(node => node.type === 'time')?.props.children).toBe(vaultMessage(undefined, 'savedAgo', { minutes: 12 }))
  expect(tree.find(node => node.type === 'progress')?.props).toMatchObject({ value: 4, max: 5 })
  expect(tree.find(node => node.props.role === 'alert')?.props.children).toBe(t.capacityOmitted(1))
  const counters = tree.find(node => node.type === 'dl')
  expect(nodes(counters).filter(node => node.type === 'dt').map(node => node.props.children))
    .toEqual([t.room, t.slotsInUse, t.retiredCount])
})

it('shows the error reason and discards a status from an earlier room setting', () => {
  const errorView = view({ status: 'error', reason: 'A test error' })
  const tree = render({ view: errorView })
  expect(nodes(tree.find(node => node.props.role === 'status')).some(node => node.props.children === errorView.reason)).toBe(true)
  const changed = render({ view: errorView, folder: { ...folder(), escrow: { mode: 'custom', room: '-new-room' } } })
  expect(changed.find(node => node.props.role === 'status')?.props['data-state']).toBe('searching')
  button(changed, t.copyCommand)!.props.onClick()
  expect(copyToClipboard).toHaveBeenCalledWith('mistl escrow rooms add -- -new-room')
})

it('fills a valid personal room in the custom form and waits for Apply', () => {
  const onChange = vi.fn()
  const props = { view: view(), personalVaultRoom: 'personal-room', onChange }
  render(props).find(node => node.props.type === 'radio' && node.props.value === 'custom')!.props.onChange()
  const custom = render(props)
  button(custom, t.usePersonalRoom)!.props.onClick()
  expect(onChange).not.toHaveBeenCalled()
  expect(render(props).find(node => node.type === 'input' && node.props.maxLength === 96)?.props.value).toBe('personal-room')
  expect(button(render({ ...props, personalVaultRoom: 'folder-room' }), t.usePersonalRoom)).toBeUndefined()
  expect(button(render({ ...props, personalVaultRoom: 'off' }), t.usePersonalRoom)).toBeUndefined()
  button(render(props), t.apply)!.props.onClick()
  expect(onChange).toHaveBeenCalledWith({ mode: 'custom', room: 'personal-room' })
})

it('shows Off without setup controls and opens app Settings on request', () => {
  const onOpenSettings = vi.fn()
  const tree = render({ folder: { ...folder(), escrow: { mode: 'off', room: '' } }, view: view(), onOpenSettings })
  expect(tree.find(node => node.props.role === 'status')?.props['data-state']).toBe('off')
  expect(tree.some(node => node.type === 'ol' || node.type === 'progress')).toBe(false)
  button(tree, t.openSettings)!.props.onClick()
  expect(onOpenSettings).toHaveBeenCalledOnce()
})
