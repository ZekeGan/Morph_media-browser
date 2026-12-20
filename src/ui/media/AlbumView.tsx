import { Button, Group, Switch, Text } from '@mantine/core'
import { useEffect, useMemo, useState } from 'react'

import {
  albumDiscs,
  albumSummary,
  type AlbumTrack,
  type AudioTags,
  shuffled,
  trackClock,
  trackKey,
  trackTitle,
} from '../../shared/album'
import type { MediaEntry } from '../../shared/explorer'
import type { FolderRow, Project } from '../../shared/model'

import { Icon } from '../common/icons'
import { t as tr } from '../i18n'
import { usePlayback } from './Playback'
import { listenState, podcastFolder, setPodcast, usePodcasts } from './podcast'

// R-657: keep recently read audio tags in memory (keyed by folder, file id, size and mtime) so reopening an album
// or finishing a paged folder listing never flashes filenames or re-fetches already-read tracks.
const MAX_TAG_CACHE = 2000
const albumTagCache = new Map<string, AudioTags>()
const tagCacheKey = (rowId: string, file: MediaEntry) =>
  `${rowId}/${file.id}:${file.size}:${file.modified}`
const rememberTag = (key: string, value: AudioTags) => {
  albumTagCache.delete(key)
  albumTagCache.set(key, value)
  if (albumTagCache.size > MAX_TAG_CACHE) {
    albumTagCache.delete(albumTagCache.keys().next().value!)
  }
}
const cachedTagsFor = (rowId: string, files: MediaEntry[]) => {
  const out: Record<string, AudioTags> = {}
  for (const file of files) {
    const cached = albumTagCache.get(tagCacheKey(rowId, file))
    if (cached !== undefined) out[trackKey(rowId, file.id)] = cached
  }
  return out
}

// R-390 / R-657: a music folder shown as an album. Tags (title, artist, album, numbers, length) are read in main
// 24 files at a time and cached in memory; tracks waiting for tags show a subtle placeholder instead of flashing
// filenames, and track order stays stable until every page and tag is read.
export function useAlbum(
  row: FolderRow,
  entries: MediaEntry[],
  options?: { hasMore?: boolean; totalAudio?: number }
) {
  const hasMore = options?.hasMore ?? false
  const totalAudio = options?.totalAudio
  const files = useMemo(() => entries.filter((entry) => entry.kind === 'audio'), [entries])
  const tracks = useMemo<AlbumTrack[]>(
    () =>
      files.map((file) => ({
        key: trackKey(row.rowId, file.id),
        rowId: row.rowId,
        fileId: file.id,
        name: file.name,
      })),
    [files, row.rowId]
  )
  const [fetched, setFetched] = useState<{ rowId: string; tags: Record<string, AudioTags> }>(
    () => ({
      rowId: row.rowId,
      tags: cachedTagsFor(row.rowId, files),
    })
  )
  const tags = useMemo(() => {
    const base = cachedTagsFor(row.rowId, files)
    if (fetched.rowId !== row.rowId) return base
    return { ...base, ...fetched.tags }
  }, [row.rowId, files, fetched])
  const ids = files.map((file) => `${file.id}:${file.size}:${file.modified}`).join('|')
  useEffect(() => {
    let active = true
    const cached = cachedTagsFor(row.rowId, files)
    setFetched((previous) =>
      previous.rowId === row.rowId
        ? { rowId: row.rowId, tags: { ...previous.tags, ...cached } }
        : { rowId: row.rowId, tags: cached }
    )
    const missing = files.filter((file) => !albumTagCache.has(tagCacheKey(row.rowId, file)))
    if (!missing.length) {
      return () => {
        active = false
      }
    }
    void (async () => {
      for (let at = 0; at < missing.length && active; at += 24) {
        const part = missing.slice(at, at + 24)
        const response = await window.explorer
          .request({ action: 'audioTags', rowId: row.rowId, fileIds: part.map((f) => f.id) })
          .catch(() => undefined)
        if (!active) return
        const read = response?.audioTags ?? {}
        const batch: Record<string, AudioTags> = {}
        for (const file of part) {
          const entry = read[file.id] ?? {}
          rememberTag(tagCacheKey(row.rowId, file), entry)
          batch[trackKey(row.rowId, file.id)] = entry
        }
        setFetched((previous) => ({
          rowId: row.rowId,
          tags: previous.rowId === row.rowId ? { ...previous.tags, ...batch } : batch,
        }))
      }
    })()
    return () => {
      active = false
    }
  }, [row.rowId, ids])
  const complete = !hasMore && tracks.every((track) => tags[track.key] !== undefined)
  const discs = useMemo(() => albumDiscs(tracks, tags, complete), [tracks, tags, complete])
  const summary = useMemo(
    () => albumSummary(tracks, tags, hasMore ? totalAudio : undefined),
    [tracks, tags, hasMore, totalAudio]
  )
  // The album order, as the queue gets it.
  const ordered = useMemo(() => {
    const byKey = new Map(tracks.map((track, index) => [track.key, files[index]]))
    return discs.flatMap((disc) => disc.tracks.map((track) => byKey.get(track.key)!))
  }, [discs, tracks, files])
  // Podcast episodes: newest first by the file's date (R-390).
  const newest = useMemo(() => [...files].sort((a, b) => b.modified - a.modified), [files])
  return { files, tracks, tags, complete, discs, summary, ordered, newest }
}

// Whether this folder is shown as a podcast on this computer.
export function usePodcast(row: FolderRow) {
  const store = usePodcasts()
  const folder = podcastFolder(row)
  return { folder, podcast: store.folders.includes(folder), places: store.episodes }
}

type Album = ReturnType<typeof useAlbum>

// 全部播放 and 隨機播放 replace the play queue with the album; a line offers to put the previous queue back.
export function AlbumActions({
  row,
  project,
  entries,
  album,
}: {
  row: FolderRow
  project: Project
  entries: MediaEntry[]
  album: Album
}) {
  const playback = usePlayback()
  const { folder, podcast, places } = usePodcast(row)
  if (!playback || !album.ordered.length) return null
  const start = (list: MediaEntry[]) => {
    playback.replace({ row, project, entries }, list, 0)
  }
  // The episode heard most recently and not finished: 從上次繼續 plays it from where it was left.
  const resume = album.newest
    .map((file) => ({ file, place: places[folder + '/' + file.id] }))
    .filter(({ place }) => listenState(place) === 'partial')
    .sort((a, b) => b.place!.at - a.place!.at)[0]?.file
  return (
    <div className="album-actions">
      <Group gap="xs">
        {podcast ? (
          <>
            <Button
              size="xs"
              leftSection={<Icon name="play" size={14} />}
              disabled={!resume}
              onClick={() => resume && start([resume])}
            >
              {tr('從上次繼續')}
            </Button>
            <Button
              size="xs"
              variant="default"
              leftSection={<Icon name="play" size={14} />}
              onClick={() => start([album.newest[0]])}
            >
              {tr('播放最新一集')}
            </Button>
          </>
        ) : (
          <>
            <Button
              size="xs"
              leftSection={<Icon name="play" size={14} />}
              onClick={() => start(album.ordered)}
            >
              {tr('全部播放')}
            </Button>
            <Button
              size="xs"
              variant="default"
              leftSection={<Icon name="shuffle" size={14} />}
              onClick={() => start(shuffled(album.ordered))}
            >
              {tr('隨機播放')}
            </Button>
          </>
        )}
        <Switch
          size="xs"
          ml="auto"
          label={tr('以 Podcast 顯示')}
          checked={podcast}
          onChange={(event) => setPodcast(folder, event.currentTarget.checked)}
        />
      </Group>
    </div>
  )
}

// The tracks by disc. A click plays the album from that track; the track playing now is marked.
export function AlbumTracks({
  row,
  project,
  entries,
  album,
}: {
  row: FolderRow
  project: Project
  entries: MediaEntry[]
  album: Album
}) {
  const playback = usePlayback()
  const { folder, podcast, places } = usePodcast(row)
  const several = album.discs.length > 1
  const play = (fileId: string) => {
    const at = album.ordered.findIndex((file) => file.id === fileId)
    playback?.replace({ row, project, entries }, album.ordered, at)
  }
  const isPlaying = (fileId: string) =>
    playback?.playing?.rowId === row.rowId && playback.playing.fileId === fileId
  // A podcast lists its episodes newest first, each with its date, length and how far it was heard; a click plays
  // only that episode, from where it was left.
  if (podcast) {
    return (
      <div className="album-tracks podcast-episodes">
        <ol>
          {album.newest.map((file) => {
            const key = trackKey(row.rowId, file.id)
            const tag = album.tags[key]
            const loaded = tag !== undefined
            const place = places[folder + '/' + file.id]
            const state = listenState(place)
            const playing = isPlaying(file.id)
            return (
              <li key={key}>
                <button
                  type="button"
                  className="album-track podcast-episode"
                  aria-current={playing ? 'true' : undefined}
                  aria-label={loaded ? undefined : trackTitle(file.name)}
                  data-state={state}
                  title={file.name}
                  onClick={() => playback?.replace({ row, project, entries }, [file], 0)}
                >
                  <span className="album-track-no">
                    {playing ? (
                      <Icon name="volume" size={14} />
                    ) : state === 'done' ? (
                      <Icon name="check" size={14} />
                    ) : null}
                  </span>
                  <span className="album-track-title">
                    {loaded ? (
                      (tag.title ?? trackTitle(file.name))
                    ) : (
                      <span className="album-track-placeholder" aria-hidden="true" />
                    )}
                    <small className="muted">
                      {' · '}
                      {new Date(file.modified).toLocaleDateString()}
                      {' · '}
                      {state === 'done'
                        ? tr('已聽完')
                        : state === 'partial'
                          ? tr('聽到一半')
                          : tr('未聽')}
                    </small>
                  </span>
                  <span className="album-track-time">
                    {trackClock(tag?.duration ?? (place?.duration || undefined))}
                  </span>
                </button>
              </li>
            )
          })}
        </ol>
      </div>
    )
  }
  return (
    <div className="album-tracks">
      {album.discs.map((disc) => (
        <section key={disc.disc} aria-label={several ? tr('第 {0} 片', disc.disc) : undefined}>
          {several && <Text className="album-disc">{tr('第 {0} 片', disc.disc)}</Text>}
          <ol>
            {disc.tracks.map((track, index) => {
              const tag = album.tags[track.key]
              const loaded = tag !== undefined
              const title = loaded ? (tag.title ?? trackTitle(track.name)) : undefined
              const playing = isPlaying(track.fileId)
              return (
                <li key={track.key}>
                  <button
                    type="button"
                    className="album-track"
                    aria-current={playing ? 'true' : undefined}
                    aria-label={loaded ? undefined : trackTitle(track.name)}
                    title={track.name}
                    onClick={() => play(track.fileId)}
                  >
                    <span className="album-track-no">
                      {playing ? <Icon name="volume" size={14} /> : (tag?.track ?? index + 1)}
                    </span>
                    <span className="album-track-title">
                      {loaded ? (
                        title
                      ) : (
                        <span className="album-track-placeholder" aria-hidden="true" />
                      )}
                      {album.summary.various && tag?.artist && (
                        <small className="muted"> · {tag.artist}</small>
                      )}
                    </span>
                    <span className="album-track-time">{trackClock(tag?.duration)}</span>
                  </button>
                </li>
              )
            })}
          </ol>
        </section>
      ))}
    </div>
  )
}
