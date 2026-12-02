import { afterEach, expect, it, vi } from 'vitest'
import { sha256 } from '@tik-choco/mistvault'
import { empty, file, GcServer, manifest, resetHarness, session } from '../escrow/contentPackGcHarness.js'
import { checkpointFingerprint, encodeCheckpoint, validateCheckpoint } from './folderCheckpoint.js'
import { buildContentPacks, readPinnedPack, reconstructContent } from './folderEscrowContent.js'
import { sharedFolderSignature } from './folderSync.js'
import { createDidIdentity, signStringWithDidIdentity, verifyStringWithDid } from '../crypto/didIdentity.js'
import { signShareEnvelope, verifyShareEnvelope } from '../p2p/p2pEnvelope.js'
import type { ShareEnvelope } from '../p2p/p2pTypes.js'

afterEach(() => { resetHarness(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('produces the same folder signature, fingerprint and pack bytes under Czech and English collation', async () => {
  const s = empty(), root = s.folders[0]
  const ids = ['d', 'ch', 'Ch']
  const bytes = new Map(ids.map((id, i) => [id, Uint8Array.of(i + 1)]))
  s.folders.push(...ids.map(id => ({ ...root, id: 'folder-' + id, name: id, parentId: root.id, shareEnabled: false })))
  s.files = await Promise.all(ids.map(id => file(bytes.get(id)!, id)))
  const orders = []
  for (const locale of ['cs', 'en']) {
    const collator = new Intl.Collator(locale)
    const spy = vi.spyOn(String.prototype, 'localeCompare').mockImplementation(function (this: string, other) {
      return collator.compare(String(this), other)
    })
    const tx = await session(new GcServer())
    const pack = await buildContentPacks(tx, root.id, 'secret', s.files, null, async f => bytes.get(f.id)!)
    const hint = sharedFolderSignature(s, root.id)
    orders.push({ hint, fingerprint: checkpointFingerprint(s, root.id), contents: pack.contents, digest: pack.packs[0].digest })
    expect(pack.packs[0].digest).toEqual(await sha256(Uint8Array.of(2, 3, 1)))

    // A v1 writer could serialize these arrays in any locale order. Verification
    // uses the stored head, bytes and segment offsets, independent of array order.
    const old = { ...manifest(s), ...pack, contents: pack.contents.toReversed() }
    old.snapshot.folders.reverse()
    old.snapshot.files.reverse()
    const verified = await validateCheckpoint(encodeCheckpoint(old), root.id, 'secret', 'app-room')
    for (const entry of verified.contents) {
      expect(await reconstructContent(entry, verified.packs, p => readPinnedPack(tx.transport, p, root.id, 'secret')))
        .toEqual(bytes.get(entry.fileId))
    }
    spy.mockRestore()
  }
  expect(orders[0]).toEqual(orders[1])
})

it('verifies legacy and current Ed25519 proofs over the original folder signature', async () => {
  const identity = await createDidIdentity()
  vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(identity) })
  const base = empty()
  const envelope: ShareEnvelope = { type: 'folder-change', from: identity.did, roomId: 'app-room',
    sentAt: base.folders[0].createdAt, clock: 1, folder: base.folders[0], changeType: 'folder-upserted',
    folderSignature: '{"folders":[{"id":"d"},{"id":"ch"}],"files":[]}' }
  // This serializer is the old client's signing and verification algorithm.
  function legacy(value: unknown, locale: string): string {
    if (!value || typeof value !== 'object') return JSON.stringify(value)
    if (Array.isArray(value)) return '[' + value.map(item => legacy(item, locale)).join(',') + ']'
    return '{' + Object.entries(value).sort(([a], [b]) => a.localeCompare(b, locale))
      .map(([k, v]) => JSON.stringify(k) + ':' + legacy(v, locale)).join(',') + '}'
  }
  const oldPayload = legacy(envelope, 'en')
  const old = { ...envelope, signature: await signStringWithDidIdentity(identity, oldPayload) }
  expect(await verifyShareEnvelope(old)).toBe(true)
  expect(await verifyShareEnvelope({ ...old, clock: 2 })).toBe(false)
  const modern = await signShareEnvelope(envelope)
  const { signature, ...unsigned } = modern
  expect(await verifyStringWithDid(identity.did, legacy(unsigned, 'ja'), signature!)).toBe(true)
  expect(await verifyShareEnvelope(modern)).toBe(true)
  expect(await verifyShareEnvelope({ ...modern, folderSignature: '' })).toBe(false)
})
