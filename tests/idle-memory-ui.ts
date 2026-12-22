// R-681: the window gives its memory back when nobody uses it, and takes it again at the first movement.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import { closeApp, launchApp, removeTestRoot } from './support/app'
import { createTestLibrary, makeTestRoot } from './support/fixtures'

const { root, local, media } = await makeTestRoot('idle-memory')
await fs.mkdir(path.join(media, 'Work'), { recursive: true })
await createTestLibrary(local, media, { name: 'Shelf', level: 2, scanAll: false })

type Probe = Window & { __levels: string[]; __focused: boolean }

const errors: string[] = []
const { app, page } = await launchApp(local, errors)
let passed = false
try {
  await page.getByRole('button', { name: '開啟專案 Shelf', exact: true }).first().waitFor()
  await page.clock.install()
  await page.evaluate(() => {
    const probe = window as unknown as Probe
    probe.__levels = []
    probe.__focused = true
    window.desktop.memoryLevel = (mode) => void probe.__levels.push(mode)
    document.hasFocus = () => probe.__focused
    window.dispatchEvent(new Event('focus'))
  })
  const levels = () =>
    page.evaluate(() => (window as unknown as Probe).__levels.splice(0).join(','))
  const focus = (on: boolean) =>
    page.evaluate((focused) => {
      ;(window as unknown as Probe).__focused = focused
      window.dispatchEvent(new Event(focused ? 'focus' : 'blur'))
    }, on)
  const move = () => page.evaluate(() => window.dispatchEvent(new PointerEvent('pointermove')))
  const pass = (seconds: number) => page.clock.runFor(seconds * 1000)

  // Two minutes without the pointer, the wheel or a key; any of them starts the time again.
  await pass(100)
  await move()
  await pass(100)
  assert.equal(await levels(), '', 'still in use')
  await pass(30)
  assert.equal(await levels(), 'low', 'left alone')
  await pass(600)
  assert.equal(await levels(), '', 'told once')
  await move()
  assert.equal(await levels(), 'normal', 'in use again')

  // Another program has the focus: fifteen seconds are enough.
  await focus(false)
  await pass(10)
  assert.equal(await levels(), '', 'a short look elsewhere')
  await pass(10)
  assert.equal(await levels(), 'low', 'working elsewhere')
  await focus(true)
  assert.equal(await levels(), 'normal', 'back in the window')

  // Sound that plays keeps it; once it stops, the memory goes back.
  await page.evaluate(() => {
    const sound = document.createElement('audio')
    sound.id = 'idle-sound'
    Object.defineProperty(sound, 'paused', { value: false, configurable: true })
    document.body.append(sound)
  })
  await focus(false)
  await pass(300)
  assert.equal(await levels(), '', 'playing in the background')
  await page.evaluate(() => document.querySelector('#idle-sound')!.remove())
  await pass(20)
  assert.equal(await levels(), 'low', 'after the sound')

  assert.deepEqual(errors, [])
  passed = true
  console.log('PASS memory is given back when the window is left alone or behind. ' + root)
} catch (error) {
  await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {})
  throw error
} finally {
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
