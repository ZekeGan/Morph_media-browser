import path from 'node:path'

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

// `sources` (R-463) adds the source-code signs (.git, project files). Only the scan of a project's own folders asks
// for them.
export async function detectGame(dir: string, options: { sources?: boolean } = {}) {
  const { found, limit } = await coreOperation<{ found?: GameDetection | null; limit?: boolean }>(
    'detectGame',
    { path: path.resolve(dir), ...options }
  )
  if (limit) throw new GameProbeLimit()
  return found ?? undefined
}
