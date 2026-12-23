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
// The same limit as for thumbnails (adapter.js decodeImage).
const MOST_PIXELS = 100_000_000

// One after the other: the host may answer two calls at the same time, and the last one said must win.
let telling = Promise.resolve()

function tellWindows(playing: NowPlaying | null, onRefused: () => void) {
  telling = telling.then(() => window.desktop?.nowPlaying?.(playing)).catch(onRefused)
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
    const now = track ?? null
    // What Windows did not take is said again with the next change.
    const forget = () => {
      if (told.current === now) told.current = undefined
    }
    if (track) {
      const known = track === told.current
      tellWindows({ paused, previous, next, track: known ? undefined : track }, forget)
    } else if (told.current !== null) {
      tellWindows(null, forget)
    }
    told.current = now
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
      const picture = await smallPicture(await response.blob())
      const canvas = new OffscreenCanvas(picture.width, picture.height)
      canvas.getContext('2d')!.drawImage(picture, 0, 0)
      picture.close()
      return await base64(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 }))
    } catch {
      if (signal.aborted) return
    }
  }
}

// Its size is known before the whole picture is decoded, so a huge one is left out.
async function smallPicture(blob: Blob) {
  const link = URL.createObjectURL(blob)
  try {
    const image = new Image()
    await new Promise((done, fail) => {
      image.onload = done
      image.onerror = fail
      image.src = link
    })
    const { naturalWidth: width, naturalHeight: height } = image
    if (!width || !height || width * height > MOST_PIXELS) throw new Error('No usable size')
    const scale = Math.min(1, COVER_EDGE / Math.max(width, height))
    return await createImageBitmap(image, {
      resizeWidth: Math.max(1, Math.round(width * scale)),
      resizeHeight: Math.max(1, Math.round(height * scale)),
      resizeQuality: 'high',
    })
  } finally {
    URL.revokeObjectURL(link)
  }
}

const base64 = (blob: Blob) =>
  new Promise<string>((done, fail) => {
    const reader = new FileReader()
    reader.onload = () => done(String(reader.result).split(',')[1])
    reader.onerror = () => fail(reader.error)
    reader.readAsDataURL(blob)
  })
