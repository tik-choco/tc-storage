import { afterEach, expect, it, vi } from 'vitest'
import { createDidIdentity } from '../crypto/didIdentity.js'
import { empty } from './contentPackGcHarness.js'
import { escrowMessages } from './i18n.js'
import { makeFolderShareUrl, readShareLink } from '../share/shareLinks.js'

afterEach(() => vi.unstubAllGlobals())

it('does not promise restore from the folder link alone when the recipient needs an access grant', async () => {
  vi.stubGlobal('location', new URL('https://example.test/drive'))
  const owner = await createDidIdentity()
  const link = makeFolderShareUrl(empty().folders[0], 'home', { name: 'Owner' }, owner.did, 'folder-key', 'approval')
  const recipient = readShareLink(new URL(link).hash)!
  expect(recipient.share.accessGrantMode).toBe('owner')
  expect(recipient.key).toBe('')
  for (const [locale, approval, key] of [
    ['en', 'approved', 'folder key'], ['ja', '承認', 'フォルダーキー'],
    ['zh-CN', '获批', '文件夹密钥'], ['zh-TW', '獲准', '資料夾金鑰'],
  ]) {
    const copy = escrowMessages(locale).explanation
    expect(copy).toContain(approval)
    expect(copy).toContain(key)
  }
})
