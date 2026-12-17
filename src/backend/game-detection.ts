import path from 'node:path'

import type { KindSample } from '../shared/kind'

import { coreOperation } from './core'

// The rules are in rust/core/src/game.rs; exceeding its limits stops the branch.
export class GameProbeLimit extends Error {
  constructor() {
    super('檔案太多，判斷不完；請確認主資料夾')
  }
}

export interface GameDetection {
  engines: string[]
  evidence: string[]
  // R-457: only program (tool) signs matched, no game rule; the user decides whether it is a game or a tool.
  tool?: boolean
}

export const insideAppBundle = (dir: string) =>
  path
    .resolve(dir)
    .split(/[\\/]/)
    .some((part) => /\.app$/i.test(part))

interface Answer {
  found?: GameDetection | null
  limit?: boolean
}

function detection({ found, limit }: Answer) {
  if (limit) throw new GameProbeLimit()
  return found ?? undefined
}

// `sources` (R-463) adds the source-code signs (.git, project files). Only the scan of a project's own folders asks
// for them.
export async function detectGame(dir: string, options: { sources?: boolean } = {}) {
  return detection(
    await coreOperation<Answer>('detectGame', { path: path.resolve(dir), ...options })
  )
}

// What is directly inside a folder: names of folders and links, and counts of the files by extension.
export interface FolderInside {
  folders: string[]
  links: string[]
  contents: Required<KindSample>
}

// One folder of a scan: the game it is (when `detect` asks), else what is inside (when `list` asks). `unread`: why the
// inside could not be listed.
export async function scanFolder(
  dir: string,
  options: { detect: boolean; sources: boolean; list: boolean }
): Promise<{ found?: GameDetection; inside?: FolderInside; unread?: string }> {
  const answer = await coreOperation<Answer & Partial<FolderInside> & { unread?: string }>(
    'scanFolder',
    { path: path.resolve(dir), ...options }
  )
  const found = detection(answer)
  return {
    found,
    inside: answer.contents ? (answer as FolderInside) : undefined,
    unread: answer.unread,
  }
}
