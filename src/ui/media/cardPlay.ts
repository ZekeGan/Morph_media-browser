import { albumDiscs, type AlbumTrack, type AudioTags, trackKey } from '../../shared/album'
import type { MediaEntry } from '../../shared/explorer'
import type { FolderRow, Project } from '../../shared/model'

import type { usePlayback } from './Playback'
import { podcastFolder } from './podcast'
import { continueTarget, type VideoPlaces } from './videoPlace'

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

type PlaybackApi = NonNullable<ReturnType<typeof usePlayback>>

async function loadAllEntries(rowId: string): Promise<MediaEntry[]> {
  const entries: MediaEntry[] = []
  let cursor: string | undefined
  for (let page = 0; page < 50; page++) {
    const res = await window.explorer.request({ action: 'content', rowId, cursor })
    const batch = res.content?.entries ?? []
    entries.push(...batch)
    cursor = res.content?.nextCursor
    if (!cursor) break
  }
  return entries
}

// R-571: on-demand album playback from a card. Play All reads audioTags first so disc/track order matches the detail page;
// Shuffle starts immediately after listing audio files.
export async function playCardAlbum(
  row: FolderRow,
  project: Project,
  playback: PlaybackApi,
  shuffle: boolean
) {
  const entries = await loadAllEntries(row.rowId)
  const files = entries.filter((entry) => entry.kind === 'audio')
  if (!files.length) return
  if (shuffle) {
    playback.replace({ row, project, entries }, files, 0, { shuffle: true })
    return
  }
  const tracks: AlbumTrack[] = files.map((file) => ({
    key: trackKey(row.rowId, file.id),
    rowId: row.rowId,
    fileId: file.id,
    name: file.name,
  }))
  const tags: Record<string, AudioTags> = {}
  for (let at = 0; at < files.length; at += 24) {
    const part = files.slice(at, at + 24)
    const response = await window.explorer
      .request({ action: 'audioTags', rowId: row.rowId, fileIds: part.map((f) => f.id) })
      .catch(() => undefined)
    const read = response?.audioTags ?? {}
    for (const file of part) tags[trackKey(row.rowId, file.id)] = read[file.id] ?? {}
  }
  const discs = albumDiscs(tracks, tags, true)
  const byKey = new Map(tracks.map((track, index) => [track.key, files[index]]))
  const ordered = discs.flatMap((disc) => disc.tracks.map((track) => byKey.get(track.key)!))
  playback.replace({ row, project, entries }, ordered, 0)
}

// R-572: on-demand video playback from a card; resumes the most recent partially watched video if any.
export async function playCardVideo(
  row: FolderRow,
  project: Project,
  playback: PlaybackApi,
  places: VideoPlaces
) {
  const entries = await loadAllEntries(row.rowId)
  const videos = entries
    .filter((entry) => entry.kind === 'video')
    .sort((a, b) => names.compare(a.name, b.name))
  if (!videos.length) return
  const resume = continueTarget(places, podcastFolder(row), videos)
  playback.replace({ row, project, entries }, videos, resume?.index ?? 0, { big: true })
}

// Quick check without listing the folder: whether any saved video place belongs to this folder.
export function hasSavedVideoPlace(places: VideoPlaces, row?: FolderRow): boolean {
  if (!row) return false
  const prefix = podcastFolder(row) + '/'
  return Object.entries(places).some(([key, place]) => {
    if (!key.startsWith(prefix)) return false
    const left = place.duration - place.time
    if (place.duration > 0 && (left < 120 || left < place.duration * 0.05)) return false
    return place.time >= 5
  })
}
