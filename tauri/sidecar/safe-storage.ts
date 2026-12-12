// R-628: website keys (electron/keys.ts) encrypted the way Electron's safeStorage does on Windows, so the Electron
// and Tauri versions read each other's site-keys.json. Chromium keeps one AES-256 key in "Local State"
// (os_crypt.encrypted_key: "DPAPI" + the key protected with the user's DPAPI); a value is "v10" + a 12-byte
// nonce + AES-GCM ciphertext + 16-byte tag. Only DPAPI needs the host; everything else is Node's crypto.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import type { KeyCipher } from '../../electron/keys'

type Dpapi = (data: Buffer, protect: boolean) => Promise<Buffer>

const PREFIX = Buffer.from('v10')
const DPAPI = Buffer.from('DPAPI')

async function readKey(file: string, dpapi: Dpapi) {
  let state: { os_crypt?: { encrypted_key?: string } } & Record<string, unknown> = {}
  try {
    state = JSON.parse(await fs.readFile(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const stored = state.os_crypt?.encrypted_key
  if (stored) {
    const protectedKey = Buffer.from(stored, 'base64')
    if (!protectedKey.subarray(0, DPAPI.length).equals(DPAPI)) throw new Error('unknown key format')
    return dpapi(protectedKey.subarray(DPAPI.length), false)
  }
  // No key yet (a new profile): make one, as Chromium would, and keep the rest of the file as it is.
  const key = randomBytes(32)
  const protectedKey = Buffer.concat([DPAPI, await dpapi(key, true)])
  state.os_crypt = { ...state.os_crypt, encrypted_key: protectedKey.toString('base64') }
  const temporary = file + '.' + process.pid + '.tmp'
  await fs.writeFile(temporary, JSON.stringify(state))
  await fs.rename(temporary, file)
  return key
}

export async function chromiumCipher(userData: string, dpapi: Dpapi): Promise<KeyCipher> {
  let key: Buffer | undefined
  try {
    await fs.mkdir(userData, { recursive: true })
    key = await readKey(path.join(userData, 'Local State'), dpapi)
    if (key.length !== 32) key = undefined
  } catch (error) {
    // Without the key, keys cannot be saved or read (they count as not set), as on a computer without encryption.
    console.error('website keys unavailable:', error)
  }
  return {
    available: () => !!key,
    encrypt(text) {
      if (!key) throw new Error('這台電腦無法加密保存金鑰')
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, nonce)
      const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
      return Buffer.concat([PREFIX, nonce, body, cipher.getAuthTag()])
    },
    decrypt(data) {
      if (!key || !data.subarray(0, PREFIX.length).equals(PREFIX)) throw new Error('cannot decrypt')
      const nonce = data.subarray(3, 15)
      const tag = data.subarray(data.length - 16)
      const decipher = createDecipheriv('aes-256-gcm', key, nonce)
      decipher.setAuthTag(tag)
      return Buffer.concat([
        decipher.update(data.subarray(15, data.length - 16)),
        decipher.final(),
      ]).toString('utf8')
    },
  }
}
