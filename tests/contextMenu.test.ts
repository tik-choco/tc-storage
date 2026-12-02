import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clampContextMenuPosition } from '../src/components/ContextMenu.js'

const viewport = { width: 800, height: 600 }
const menu = { width: 220, height: 180 }

test('context menu stays at the cursor when it fits', () => {
  assert.deepEqual(clampContextMenuPosition({ clientX: 150, clientY: 120 }, menu, viewport), { left: 150, top: 120 })
})

test('context menu is clamped inside the right and bottom edges', () => {
  assert.deepEqual(clampContextMenuPosition({ clientX: 790, clientY: 590 }, menu, viewport), { left: 572, top: 412 })
})

test('context menu respects the top and left margins', () => {
  assert.deepEqual(clampContextMenuPosition({ clientX: -10, clientY: 0 }, menu, viewport), { left: 8, top: 8 })
})

test('context menu does not move off the top or left in a very small viewport', () => {
  assert.deepEqual(clampContextMenuPosition({ clientX: 50, clientY: 50 }, menu, { width: 100, height: 80 }), { left: 8, top: 8 })
})
