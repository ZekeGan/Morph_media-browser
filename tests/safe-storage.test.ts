import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { chromiumCipher } from '../src/backend/sidecar/safe-storage'

// DPAPI itself needs the Tauri host; here it only marks the bytes, so the file handling can be checked.
const dpapi = async (data: Buffer, protect: boolean) => {
  if (protect) return Buffer.concat([Buffer.from('P:'), data])
  if (data.subarray(0, 2).toString() !== 'P:') throw new Error('other user')
  return data.subarray(2)
}

test('R-628: website keys use the key in Local State and keep the rest of that file', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'morph-safe-storage-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'Local State')
  await fs.writeFile(
    file,
    JSON.stringify({ browser: { kept: 1 }, os_crypt: { audit_enabled: true } })
  )

  const first = await chromiumCipher(dir, dpapi)
  assert.equal(first.available(), true)
  const secret = first.encrypt('金鑰 key')
  assert.equal(secret.subarray(0, 3).toString(), 'v10')
  const state = JSON.parse(await fs.readFile(file, 'utf8'))
  assert.equal(state.browser.kept, 1)
  assert.equal(state.os_crypt.audit_enabled, true)

  // A later start finds the same key; a changed value is refused.
  const second = await chromiumCipher(dir, dpapi)
  assert.equal(second.decrypt(secret), '金鑰 key')
  const changed = Buffer.from(secret)
  changed[changed.length - 1] ^= 1
  assert.throws(() => second.decrypt(changed))
})

test('R-628: an unreadable Local State is left alone and keys count as unavailable', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'morph-safe-storage-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  t.mock.method(console, 'error', () => {})
  const file = path.join(dir, 'Local State')
  await fs.writeFile(file, '{broken')
  const cipher = await chromiumCipher(dir, dpapi)
  assert.equal(cipher.available(), false)
  assert.equal(await fs.readFile(file, 'utf8'), '{broken')
})
