// What the tags of songs say, read once and shared by the album page, the player, its queue and Windows' media panel,
// so a song has the same name everywhere (R-755). Reading a file's tags is the backend's; nothing is stored here
// beyond this session.
import { useEffect, useMemo, useReducer } from 'react'

import { artistLine, type AudioTags, trackNames } from '../../shared/album'
import type { MediaEntry } from '../../shared/explorer'
import type { FolderRow } from '../../shared/model'

// R-657: recently read tags stay in memory (keyed by folder, file id, size and mtime), so an album opened again and a
// song that starts never show the file name first.
const MAX_TAGS = 2000
// The backend takes no more files than this at a time.
export const FILES_AT_ONCE = 24
const known = new Map<string, AudioTags>()

const keyOf = (rowId: string, file: MediaEntry) =>
  `${rowId}/${file.id}:${file.size}:${file.modified}`

export const cachedTags = (rowId: string, file: MediaEntry) => known.get(keyOf(rowId, file))

function rememberTags(rowId: string, file: MediaEntry, tags: AudioTags) {
  const key = keyOf(rowId, file)
  known.delete(key)
  known.set(key, tags)
  if (known.size > MAX_TAGS) known.delete(known.keys().next().value!)
}

// Reads what is not known yet, for up to FILES_AT_ONCE files. What could not be read is not kept, so whoever asks
// next tries again.
export async function readTags(rowId: string, files: MediaEntry[]) {
  const missing = files.filter((file) => !cachedTags(rowId, file))
  if (!missing.length) return
  const answer = await window.explorer
    .request({ action: 'audioTags', rowId, fileIds: missing.map((file) => file.id) })
    .catch(() => undefined)
  if (!answer) return
  for (const file of missing) rememberTags(rowId, file, answer.audioTags?.[file.id] ?? {})
}

export interface PlayingNames {
  title: string
  // 演出者 · 專輯; empty without tags.
  artist: string
  // For screen readers and tests: the title of the tags, else the whole file name.
  label: string
  // The tags are still on their way: the file name stands in, and is not shown for the first moment.
  isReading: boolean
}

export function playingNames(file: MediaEntry, tags?: AudioTags, isReading = false): PlayingNames {
  const names = trackNames(file.name, tags)
  return {
    title: names.title,
    artist: artistLine(names),
    label: tags?.title || file.name,
    isReading,
  }
}

export interface PlayingFile {
  row: FolderRow
  file: MediaEntry
}

// The names of these files now, reading the tags that are not known yet.
export function usePlayingNames(files: PlayingFile[]) {
  const [, showRead] = useReducer((count: number) => count + 1, 0)
  const wanted = useMemo(
    () => files.map(({ row, file }) => keyOf(row.rowId, file)).join('|'),
    [files]
  )

  useEffect(() => {
    let isActive = true
    const folders = new Map<string, MediaEntry[]>()
    for (const { row, file } of files) {
      if (file.kind !== 'audio' || cachedTags(row.rowId, file)) continue
      folders.set(row.rowId, [...(folders.get(row.rowId) ?? []), file])
    }
    void (async () => {
      for (const [rowId, list] of folders) {
        for (let at = 0; at < list.length && isActive; at += FILES_AT_ONCE) {
          await readTags(rowId, list.slice(at, at + FILES_AT_ONCE))
          if (isActive) showRead()
        }
      }
    })()
    return () => {
      isActive = false
    }
  }, [wanted])

  return ({ row, file }: PlayingFile) => {
    const tags = cachedTags(row.rowId, file)
    return playingNames(file, tags, file.kind === 'audio' && !tags)
  }
}
