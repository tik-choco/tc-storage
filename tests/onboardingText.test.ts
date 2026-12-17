import assert from 'node:assert/strict'
import test from 'node:test'
import { onboardingText } from '../src/components/onboardingText.js'

test('setup guide text follows the display language', () => {
  assert.equal(onboardingText('en-US').open, 'Open setup guide')
  assert.equal(onboardingText('en-US').start, 'Get started')
  assert.equal(onboardingText('ja-JP').open, 'セットアップガイドを開く')
  assert.equal(onboardingText('ja-JP').start, 'はじめる')
  assert.equal(onboardingText('zh-CN').start, '开始')
  assert.equal(onboardingText('zh-TW').start, '開始')
  assert.equal(onboardingText('fr-FR'), onboardingText('en'))
})

test('English setup guide contains no Japanese', () => {
  for (const [key, text] of Object.entries(onboardingText('en'))) {
    assert.doesNotMatch(text, /[\u3000-\u30ff\u4e00-\u9fff]/, key)
  }
})
