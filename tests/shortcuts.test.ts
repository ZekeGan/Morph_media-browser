import assert from 'node:assert/strict'
import { test } from 'node:test'

import { nextBox } from '../src/ui/browse/arrowSelect'
import {
  giveKey,
  keyOwner,
  keyParts,
  keysOf,
  pressedKey,
  readChanged,
  refusedKey,
  resetKeys,
  shortcutIn,
  shortcuts,
} from '../src/ui/common/shortcuts'

const press = (key: string, held: Partial<Record<'ctrl' | 'alt' | 'shift', boolean>> = {}) => ({
  key,
  ctrlKey: !!held.ctrl,
  altKey: !!held.alt,
  shiftKey: !!held.shift,
  metaKey: false,
})

test('a key press is written with its helpers first; a sign needs no Shift (R-712)', () => {
  assert.equal(pressedKey(press('k', { ctrl: true })), 'Ctrl+K')
  assert.equal(pressedKey(press('N', { shift: true })), 'Shift+N')
  assert.equal(pressedKey(press(' ')), 'Space')
  assert.equal(pressedKey(press('+', { shift: true })), '+')
  assert.equal(pressedKey(press('Control', { ctrl: true })), undefined)
  assert.deepEqual(keyParts('Ctrl++'), ['Ctrl', '+'])
  assert.deepEqual(keyParts('+'), ['+'])
})

test('no two shortcuts of one place come with the same key', () => {
  for (const shortcut of shortcuts) {
    for (const key of shortcut.keys) {
      assert.equal(keyOwner(shortcut.id, key, {}), undefined, shortcut.id + ' ' + key)
    }
  }
  assert.equal(shortcutIn(press(' '), 'main'), 'play.toggle')
  assert.equal(shortcutIn(press(' '), 'reader'), 'read.onward')
  assert.equal(shortcutIn(press('F11'), 'reader'), undefined)
  // R-744: the arrows only move the page, and T and A are free.
  assert.equal(shortcutIn(press('ArrowDown'), 'reader'), 'read.move')
  assert.equal(shortcutIn(press('f'), 'reader'), 'read.immersive')
  assert.equal(shortcutIn(press('t'), 'reader'), undefined)
  assert.equal(shortcutIn(press('a'), 'reader'), undefined)
})

test('a changed key moves over from the shortcut that had it, and the defaults come back', () => {
  const first = giveKey({}, 'app.refresh', 'Ctrl+K')
  assert.deepEqual(keysOf('app.refresh', first), ['Ctrl+K'])
  assert.deepEqual(keysOf('app.search', first), [])
  const back = resetKeys(first, 'app.search')
  assert.deepEqual(keysOf('app.search', back), ['Ctrl+K'])
  assert.deepEqual(keysOf('app.refresh', back), [])
  assert.deepEqual(giveKey({ 'app.refresh': ['F6'] }, 'app.refresh', 'F5'), {})
  // The new key takes the place of all keys the shortcut had.
  assert.deepEqual(keysOf('play.toggle', giveKey({}, 'play.toggle', 'P')), ['P'])
})

test('keys with another use are refused, and letters alone on the browse page', () => {
  assert.ok(refusedKey('app.refresh', 'Tab'))
  assert.ok(refusedKey('app.refresh', 'Ctrl+C'))
  assert.ok(refusedKey('app.refresh', 'R'))
  assert.equal(refusedKey('app.refresh', 'Ctrl+R'), undefined)
  assert.equal(refusedKey('play.mute', 'X'), undefined)
})

test('stored keys are taken only as far as they are known', () => {
  assert.deepEqual(readChanged('{'), {})
  assert.deepEqual(readChanged('[1]'), {})
  assert.deepEqual(
    readChanged('{"app.refresh":["F6",3,"F7"],"gone":["A"],"app.close":["Q"],"app.search":"X"}'),
    { 'app.refresh': ['F6'] }
  )
})

test('arrows go to the folder beside, over the end of a line and into a shorter last one (R-714)', () => {
  const box = (id: string, column: number, line: number) => ({
    id,
    left: column * 110,
    right: column * 110 + 100,
    top: line * 60,
    bottom: line * 60 + 50,
  })
  const boxes = [box('a', 0, 0), box('b', 1, 0), box('c', 2, 0), box('d', 0, 1), box('e', 1, 1)]
  const go = (id: string, to: 'left' | 'right' | 'up' | 'down', lines = true) =>
    nextBox(boxes, id, to, lines)?.id
  assert.equal(go('a', 'right'), 'b')
  assert.equal(go('b', 'down'), 'e')
  assert.equal(go('c', 'right'), 'd')
  assert.equal(go('d', 'left'), 'c')
  assert.equal(go('c', 'down'), 'e')
  assert.equal(go('e', 'down'), undefined)
  assert.equal(go('a', 'left'), undefined)
  assert.equal(go('c', 'right', false), undefined)
})
