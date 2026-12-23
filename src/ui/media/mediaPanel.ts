import { useEffect, useRef, useState } from 'react'

import { trackTitle } from '../../shared/album'
import type { MediaEntry } from '../../shared/explorer'
import { audioCoverUrl } from '../../shared/mediaUrl'
import type { FolderRow } from '../../shared/model'
import type { NowPlaying, PanelTrack } from '../../shared/requests'
import type { MediaKey } from '../../shared/workspace'

type Item = { id: string; row: FolderRow; file: MediaEntry }
type Keys = Partial<Record<MediaKey, () => unknown>>

const COVER_EDGE = 300

// One after the other: the host may answer two calls at the same time, and the last one said must win.
let telling = Promise.resolve()

function tellWindows(playing: NowPlaying | null) {
  telling = telling.then(() => window.desktop?.nowPlaying?.(playing)).catch(() => {})
}

// R-706, R-707: Windows' media panel shows the item of the playback queue, and the media keys of headphones and
// keyboards work it, also while the window is in the background. Without a previous or a next one that key does
// nothing, as the player greys out its button. `covers` are tried in this order.
export function useMediaPanel(
  item: Item | undefined,
  covers: (string | undefined)[],
  paused: boolean,
  keys: Keys
) {
  const latest = useRef(keys)
  latest.current = keys
  useEffect(() => window.desktop?.onMediaKey?.((key) => latest.current[key]?.()), [])

  const [read, setRead] = useState<PanelTrack>()
  useEffect(() => {
    setRead((track) => (item ? track : undefined))
    if (!item) return
    const left = new AbortController()
    void (async () => {
      const track = await trackOf(item)
      if (left.signal.aborted) return
      setRead(track)
      // The title does not wait for the cover, which can be a large picture.
      const cover = await smallCover(covers, left.signal)
      if (cover && !left.signal.aborted) setRead({ ...track, cover })
    })()
    return () => left.abort()
  }, [item?.id])

  // While the next item is read, the panel keeps the one before it.
  const track = item && read
  const previous = !!keys.previous
  const next = !!keys.next
  // null: nothing. Undefined at first, so that a reloaded page takes away what it showed before.
  const told = useRef<PanelTrack | null>(undefined)
  useEffect(() => {
    if (track) {
      tellWindows({
        paused,
        previous,
        next,
        track: track === told.current ? undefined : track,
      })
    } else if (told.current !== null) {
      tellWindows(null)
    }
    told.current = track ?? null
  }, [track, paused, previous, next])
}

async function trackOf({ row, file }: Item): Promise<PanelTrack> {
  const answer =
    file.kind === 'audio'
      ? await window.explorer
          .request({ action: 'audioTags', rowId: row.rowId, fileIds: [file.id] })
          .catch(() => undefined)
      : undefined
  const tags = answer?.audioTags?.[file.id]
  return {
    kind: file.kind === 'audio' ? 'audio' : 'video',
    title: tags?.title || trackTitle(file.name),
    artist: tags?.artist || tags?.albumArtist || '',
    album: tags?.album || row.name,
  }
}

// The item's own picture: the cover inside a song, a frame of a video.
export const ownCover = (file: MediaEntry) =>
  file.kind === 'audio' ? audioCoverUrl(file.url) : file.thumb

// The first of these pictures that loads, as a small JPEG in base64.
async function smallCover(urls: (string | undefined)[], signal: AbortSignal) {
  for (const url of urls) {
    if (!url) continue
    try {
      const response = await fetch(url, { signal })
      // 204: a song without a cover.
      if (response.status !== 200) continue
      const picture = await createImageBitmap(await response.blob())
      const scale = Math.min(1, COVER_EDGE / Math.max(picture.width, picture.height))
      const canvas = new OffscreenCanvas(
        Math.max(1, Math.round(picture.width * scale)),
        Math.max(1, Math.round(picture.height * scale))
      )
      const context = canvas.getContext('2d')!
      context.imageSmoothingQuality = 'high'
      context.drawImage(picture, 0, 0, canvas.width, canvas.height)
      picture.close()
      return await base64(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 }))
    } catch {
      if (signal.aborted) return
    }
  }
}

const base64 = (blob: Blob) =>
  new Promise<string>((done, fail) => {
    const reader = new FileReader()
    reader.onload = () => done(String(reader.result).split(',')[1])
    reader.onerror = () => fail(reader.error)
    reader.readAsDataURL(blob)
  })
