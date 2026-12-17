import os from 'node:os'
import path from 'node:path'

import { httpUrl } from '../shared/fields'
import type { FolderRecord } from '../shared/model'

import { coreOperation } from './core'

// Game page extras (R-305–R-310): everything here is read-only: the game folder is read by rust/core/src/game_extras.rs,
// its record here. The window only ever learns names and labels, never paths it could hand back to be opened.

// R-307: the Steam App ID from steam_appid.txt at the top of the game, or from a Steam import on the folder.
export async function steamAppId(root: string, record: FolderRecord | undefined) {
  const found = await coreOperation<string | null>('steamApp', { path: path.resolve(root) })
  if (found) return found
  const value = record?.attributes.find((a) => a.attributeId === 'steam-app_id')?.value
  const id = typeof value === 'number' || typeof value === 'string' ? String(value) : ''
  return /^[1-9]\d{0,9}$/.test(id) && Number(id) <= 4294967295 ? id : undefined
}

// R-310, R-316: the work's page on a store, from what a website import saved. Catalogue sites (VNDB, Bangumi…)
// are not stores, so they give no button. HTTPS only.
export const storeSites: Record<string, string> = {
  steam: 'Steam',
  dlsite: 'DLsite',
  fanza: 'FANZA',
  booth: 'BOOTH',
}

export function store(record: FolderRecord | undefined) {
  const attributes = record?.attributes ?? []
  const site = (id: string) => id.slice(0, id.indexOf('-'))
  const order = (id: string) => (id === 'steam-store_url' ? 0 : id.endsWith('-store_url') ? 1 : 2)
  const found = attributes
    .filter(
      (a) => /-(store_url|source_url)$/.test(a.attributeId) && site(a.attributeId) in storeSites
    )
    .sort((a, b) => order(a.attributeId) - order(b.attributeId))
    .find((a) => typeof a.value === 'string' && httpUrl(a.value) && a.value.startsWith('https://'))
  return found
    ? { url: found.value as string, site: storeSites[site(found.attributeId)] }
    : undefined
}

export const storeUrl = (record: FolderRecord | undefined) => store(record)?.url

// R-305, R-384: where the engine keeps saves. `found` is a folder that exists; `pending` is a place the engine is known
// to use that does not exist yet (the game has not saved: "no saves yet"); `unknown` is when nothing can be worked out.
export type SaveGuess = { state: 'found'; folder: string } | { state: 'pending' | 'unknown' }

export const engineSave = (root: string, engines: string[], home = os.homedir()) =>
  coreOperation<SaveGuess>('engineSave', { path: path.resolve(root), engines, home })

// R-306: bundled settings tools and manuals at the top of the game folder; nothing is run or added until the user picks
// it.
export async function bundledSuggestions(root: string) {
  const found = await coreOperation<{ name: string; role: 'config' | 'manual' }[]>('bundledFiles', {
    path: path.resolve(root),
  })
  return found
    .sort((a, b) => a.role.localeCompare(b.role) || a.name.localeCompare(b.name))
    .slice(0, 20)
}

// R-319: the profiles made in Locale Emulator, next to its program.
export async function localeProfiles(runner: string | undefined) {
  if (!runner) return []
  return coreOperation<{ guid: string; name: string }[]>('localeProfiles', {
    path: path.resolve(runner),
  })
}
