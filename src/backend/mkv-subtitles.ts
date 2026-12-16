// R-412: the subtitle tracks inside a Matroska file (.mkv, .webm), read by Rust (R-640: rust/core/src/mkv.rs, which
// holds the limits). What is read arrives in parts, so the player can show the first cues before the end.
import { randomUUID } from 'node:crypto'

import type { Cue } from '../shared/subtitles'
import type { VobsubHeader } from '../shared/vobsub'

import { coreOperation } from './core'

export type EmbeddedFormat = 'srt' | 'ass' | 'ssa' | 'vtt'

export interface EmbeddedTrack {
  number: number
  language?: string
  name?: string
  default?: boolean
  forced?: boolean
  // PGS, VobSub and other picture subtitles: nothing to read as text.
  graphic: boolean
  format?: EmbeddedFormat
  cues: Cue[]
  // R-425: the track went past the limits; what is here is only part of it.
  truncated?: boolean
  // R-421: a VobSub track whose pictures can be shown, and its cues.
  picture?: PictureInfo
  pictures?: PictureCue[]
}

export interface PictureInfo extends VobsubHeader {
  // How the track's blocks are stored: zlib, and the leading bytes stripped from each (base64).
  zlib: boolean
  strip?: string
}

// One picture cue: its time and where its (still compressed) packet is in the file.
export interface PictureCue {
  start: number
  end: number
  at: number
  size: number
}

export interface ReadOptions {
  onProgress?: (fraction: number) => void
  ms?: number
  // Smaller limits than the reader's own, for tests.
  limits?: Partial<Record<'cuesPerTrack' | 'textTotal' | 'tracksElement' | 'blockPayload', number>>
  // R-417: called once the track list is known, before any cue is read; the cue arrays then fill while reading.
  onTracks?: (tracks: EmbeddedTrack[]) => void
  // R-417: the playback time to read first (seconds), asked again while reading so a jump moves the reading there.
  focus?: () => number
  // R-425: stops the read (another video was opened).
  signal?: AbortSignal
}

export const CANCELLED = '已取消讀取內嵌字幕'
export const TIMED_OUT = '讀取內嵌字幕逾時'
const FOCUS_EVERY = 100

interface ReadEvent {
  tracks?: EmbeddedTrack[]
  // The index could not be trusted: what was read is dropped and read again.
  reset?: boolean
  fraction?: number
  // The track's place in the list, then start, end and text, or start, end, at and size.
  cues?: ([number, number, number, string] | [number, number, number, number, number])[]
  truncated?: number[]
}

export async function readMkvSubtitles(
  file: string,
  options: ReadOptions = {}
): Promise<EmbeddedTrack[]> {
  if (options.signal?.aborted) throw new Error(CANCELLED)
  const job = randomUUID()
  let live: EmbeddedTrack[] = []
  let turn = 0
  let focus: number | undefined
  let percent = -1
  const tell = (message: object) =>
    void coreOperation('mkvControl', { job, ...message }).catch(() => {})
  const follow = () => {
    const now = options.focus?.() ?? 0
    if (now === focus) return
    focus = now
    tell({ turn: ++turn, focus })
  }
  const stop = () => tell({ stop: true })
  const onEvent = (event: ReadEvent) => {
    if (event.tracks) {
      live = event.tracks
      options.onTracks?.(live)
    }
    if (event.reset) {
      for (const track of live) {
        track.cues.length = 0
        if (track.pictures) track.pictures.length = 0
        track.truncated = undefined
      }
    }
    for (const [track, start, end, third, size] of event.cues ?? []) {
      if (typeof third === 'string') live[track].cues.push({ start, end, text: third })
      else live[track].pictures?.push({ start, end, at: third, size: size! })
    }
    for (const track of event.truncated ?? []) live[track].truncated = true
    const now = Math.floor((event.fraction ?? 0) * 100)
    if (event.fraction !== undefined && now !== percent) {
      percent = now
      options.onProgress?.(event.fraction)
    }
  }
  focus = options.focus?.() ?? 0
  options.signal?.addEventListener('abort', stop, { once: true })
  const timer = setInterval(follow, FOCUS_EVERY)
  try {
    return await coreOperation<EmbeddedTrack[]>(
      'mkvSubtitles',
      { path: file, job, focus, ms: options.ms, limits: options.limits },
      onEvent as (event: never) => void
    )
  } finally {
    clearInterval(timer)
    options.signal?.removeEventListener('abort', stop)
  }
}

// R-421: the packets of some picture cues, read from the places noted while the file was read. A place that no longer
// holds a packet (or lies outside the file) gives undefined for that cue.
export async function readPicturePackets(
  file: string,
  picture: PictureInfo,
  cues: PictureCue[]
): Promise<(Buffer | undefined)[]> {
  const { zlib, strip } = picture
  const packets = await coreOperation<(string | null)[]>('mkvPictures', {
    path: file,
    zlib,
    strip,
    cues: cues.map(({ at, size }) => ({ at, size })),
  })
  return packets.map((packet) => (packet === null ? undefined : Buffer.from(packet, 'base64')))
}
