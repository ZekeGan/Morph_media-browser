import fs from 'node:fs'
import path from 'node:path'

export const APP_DATA_DIR = 'morph'
export const LEGACY_APP_DATA_DIR = 'media-viewer'

export interface UserDataResolution {
  dir: string
  migrated: boolean
  conflict?: boolean
  fallbackReason?: string
}

const lstatSafe = (target: string): fs.Stats | undefined => {
  try {
    return fs.lstatSync(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined
    throw error
  }
}

// R-587: migrate local app data from %APPDATA%/media-viewer to %APPDATA%/morph once at startup.
// Never overwrites a non-empty target directory, never follows symlinks/junctions, and falls back
// to the legacy folder if an atomic rename fails (e.g. file handle locked) so user data is never lost.
export function resolveUserDataDir(
  appData: string,
  {
    targetName = APP_DATA_DIR,
    legacyName = LEGACY_APP_DATA_DIR,
    renameSync = fs.renameSync,
  }: {
    targetName?: string
    legacyName?: string
    renameSync?: (oldPath: string, newPath: string) => void
  } = {}
): UserDataResolution {
  const target = path.join(appData, targetName)
  const legacy = path.join(appData, legacyName)

  let legacyStat: fs.Stats | undefined
  let targetStat: fs.Stats | undefined
  try {
    legacyStat = lstatSafe(legacy)
    targetStat = lstatSafe(target)
  } catch (error) {
    return {
      dir: target,
      migrated: false,
      fallbackReason: error instanceof Error ? error.message : String(error),
    }
  }

  if (!legacyStat) return { dir: target, migrated: false }
  if (!legacyStat.isDirectory() || legacyStat.isSymbolicLink()) {
    return { dir: target, migrated: false }
  }

  const recoverAfterError = (error: unknown): UserDataResolution => {
    const reason = error instanceof Error ? error.message : String(error)
    let legacyNow: fs.Stats | undefined
    let targetNow: fs.Stats | undefined
    try {
      legacyNow = lstatSafe(legacy)
      targetNow = lstatSafe(target)
    } catch {
      return { dir: legacy, migrated: false, fallbackReason: reason }
    }
    // Another instance completed the migration concurrently: join target so single-instance lock matches.
    if (!legacyNow && targetNow?.isDirectory() && !targetNow.isSymbolicLink()) {
      return { dir: target, migrated: false }
    }
    // Target exists (e.g. rmdirSync failed with ENOTEMPTY): treat as conflict, never recreate legacy.
    if (targetNow) {
      return { dir: target, migrated: false, conflict: true }
    }
    return { dir: legacy, migrated: false, fallbackReason: reason }
  }

  if (targetStat) {
    // Only replace target if it is a regular empty directory (e.g. an empty placeholder);
    // any non-empty target stays authoritative and legacy is preserved untouched.
    if (targetStat.isDirectory() && !targetStat.isSymbolicLink()) {
      let empty = false
      try {
        empty = fs.readdirSync(target).length === 0
      } catch {
        empty = false
      }
      if (empty) {
        try {
          fs.rmdirSync(target)
          renameSync(legacy, target)
          return { dir: target, migrated: true }
        } catch (error) {
          return recoverAfterError(error)
        }
      }
    }
    return { dir: target, migrated: false, conflict: true }
  }

  try {
    renameSync(legacy, target)
    return { dir: target, migrated: true }
  } catch (error) {
    return recoverAfterError(error)
  }
}
