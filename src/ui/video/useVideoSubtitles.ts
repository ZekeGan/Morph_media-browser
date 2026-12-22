import { type RefObject, useEffect, useRef, useState } from 'react'

import {
  defaultSubtitle,
  type EmbeddedPictures,
  type EmbeddedSubtitleInfo,
  type ExplorerResponse,
  type MediaEntry,
  type SubtitlePrefs,
} from '../../shared/explorer'
import type { FolderRow } from '../../shared/model'
import type { ExplorerRequest } from '../../shared/requests'
import { type Cue, parseSubtitles } from '../../shared/subtitles'
import { chooseSubtitleTrack, trackPreference } from '../../shared/subtitleTrack'

import { describeError } from '../notices/errors'
import { embeddedLabel } from './embeddedLabel'
import type { EmbeddedState } from './VideoSubtitleSettings'

// The subtitles of the playing video: a file, a track inside the video, or a picture track, and how they look.
// latest, currentFile and mounted are the viewer's own: an answer for a video no longer open is dropped.
export function useVideoSubtitles({
  row,
  file,
  latest,
  currentFile,
  mounted,
  video,
  subtitles,
  time,
  run,
  setError,
  setCaptions,
}: {
  row: FolderRow
  file: MediaEntry | undefined
  latest: RefObject<FolderRow>
  currentFile: RefObject<string | undefined>
  mounted: RefObject<boolean>
  video: RefObject<HTMLVideoElement | null>
  subtitles: MediaEntry[]
  time: number
  run: (request: ExplorerRequest) => Promise<ExplorerResponse | undefined>
  setError: (value: string) => void
  setCaptions: (value: boolean) => void
}) {
  const [subtitle, setSubtitle] = useState<ExplorerResponse['subtitle']>()
  const [cues, setCues] = useState<Cue[]>([])
  // R-412: the subtitle tracks inside the playing MKV/WebM, read when the subtitle settings are opened.
  const [embedded, setEmbedded] = useState<EmbeddedState>()
  // R-417: the embedded track shown while its cues are still being read, and when it was last fetched again.
  const partialTrack = useRef<EmbeddedSubtitleInfo | undefined>(undefined)
  const partialRefreshed = useRef(0)
  // R-421: the chosen picture (VobSub) track: the stretch of cues around the playback time, the track it is
  // from, and the time last asked for.
  const [pictures, setPictures] = useState<EmbeddedPictures>()
  const pictureTrack = useRef<EmbeddedSubtitleInfo | undefined>(undefined)
  const pictureAsked = useRef(0)
  const offsetLive = useRef(0)
  const subtitleLive = useRef<ExplorerResponse['subtitle']>(undefined)

  const [settings, setSettings] = useState(defaultSubtitle)
  const saving = useRef(false)
  // R-432: whether a subtitle is already loaded now, read when the embedded track list arrives.
  subtitleLive.current = subtitle

  const save = async () => {
    if (!file || !subtitle || row.readonly || !latest.current.record || saving.current) return

    saving.current = true

    try {
      await run({
        action: 'playback',
        rowId: row.rowId,
        revision: latest.current.record.revision,
        fileId: file.id,
        time: 0,
        subtitle: subtitle.token,
        settings,
      })
    } finally {
      saving.current = false
    }
  }

  const apply = (value: ExplorerResponse['subtitle']) => {
    if (!value) return
    if (!value.partial) partialTrack.current = undefined
    pictureTrack.current = undefined
    setPictures(undefined)

    try {
      // R-417: an embedded track still being read may have nothing yet near the start.
      const parsed = value.partial && !value.text.trim() ? [] : parseSubtitles(value.text)
      setCues(parsed)
      setSubtitle(value)
      setCaptions(true)
      setSettings(
        latest.current.record?.details?.playback?.[file?.id ?? '']?.settings?.[value.token] ??
          defaultSubtitle()
      )
      setError('')
    } catch (reason) {
      setError(String(reason))
    }
  }

  const load = async (entry?: MediaEntry, external?: File) => {
    const target = currentFile.current

    try {
      const result = external
        ? await window.explorer.dropSubtitle(row.rowId, external)
        : await window.explorer.request(
            entry
              ? {
                  action: 'subtitle',
                  rowId: row.rowId,
                  fileId: entry.id,
                  encoding: settings.encoding,
                }
              : { action: 'chooseSubtitle', rowId: row.rowId }
          )
      if (mounted.current && currentFile.current === target) apply(result.subtitle)
    } catch (reason) {
      if (mounted.current && currentFile.current === target) setError(String(reason))
    }
  }
  // R-412: one embedded track; main returns it as SRT text, so it loads like a subtitle file.
  // R-417: while the video is still being read, main gives the cues read so far (partial) and reads near the
  // playback time first; the track is fetched again as reading goes on (refresh keeps the subtitle settings).
  const loadEmbedded = async (track: EmbeddedSubtitleInfo, refresh = false) => {
    if (track.picture) return loadPictures(track, refresh)
    const target = currentFile.current
    if (!target) return
    try {
      const result = await window.explorer.request({
        action: 'embeddedSubtitle',
        rowId: row.rowId,
        fileId: target,
        track: track.number,
        early: true,
        time: video.current?.currentTime ?? 0,
      })
      if (!mounted.current || currentFile.current !== target || !result.subtitle) return
      if (refresh && partialTrack.current?.number !== track.number) return
      const value = { ...result.subtitle, name: embeddedLabel(track) }
      partialTrack.current = value.partial ? track : undefined
      if (!refresh) apply(value)
      else {
        setCues(value.text.trim() ? parseSubtitles(value.text) : [])
        setSubtitle(value)
      }
    } catch (reason) {
      if (mounted.current && currentFile.current === target) setError(describeError(reason).message)
    }
  }
  // R-421: a picture (VobSub) track. Main answers with the cues around the asked time only, so this is asked again
  // as playback moves on (refresh), and while the video is still being read like a text track.
  const loadPictures = async (track: EmbeddedSubtitleInfo, refresh = false) => {
    const target = currentFile.current
    if (!target) return
    const token = 'emb-' + track.number
    const saved =
      latest.current.record?.details?.playback?.[target]?.settings?.[token] ?? defaultSubtitle()
    // The cues that show now are the ones timed before the subtitle delay.
    const asked = Math.max(
      0,
      (video.current?.currentTime ?? 0) - (refresh ? offsetLive.current : saved.offset)
    )
    pictureAsked.current = asked
    try {
      const result = await window.explorer.request({
        action: 'embeddedPictures',
        rowId: row.rowId,
        fileId: target,
        track: track.number,
        early: true,
        time: asked,
      })
      if (!mounted.current || currentFile.current !== target || !result.pictures) return
      if (refresh && pictureTrack.current?.number !== track.number) return
      const value = { ...result.pictures, name: embeddedLabel(track) }
      partialTrack.current = value.partial ? track : undefined
      pictureTrack.current = track
      if (!refresh) {
        setCues([])
        setSubtitle({ token, name: value.name, text: '', portable: false })
        setCaptions(true)
        setSettings(saved)
        setError('')
      }
      setPictures(value)
    } catch (reason) {
      if (mounted.current && currentFile.current === target) setError(describeError(reason).message)
    }
  }
  const importSubtitle = async () => {
    if (!subtitle) return
    const result = await run({
      action: 'subtitle',
      rowId: row.rowId,
      externalToken: subtitle.token,
      import: true,
      encoding: settings.encoding,
    })
    apply(result?.subtitle)
  }

  const changeSubtitleEncoding = async (v: string | null) => {
    if (!subtitle || !v) return
    try {
      const result = await window.explorer.request({
        action: 'subtitle',
        rowId: row.rowId,
        ...(subtitles.some((s) => s.id === subtitle.token)
          ? { fileId: subtitle.token }
          : { externalToken: subtitle.token }),
        encoding: v,
      })
      if (result.subtitle) {
        const parsed = parseSubtitles(result.subtitle.text)
        setCues(parsed)
        setSubtitle(result.subtitle)
        setSettings((s) => ({ ...s, encoding: v as SubtitlePrefs['encoding'] }))
      }
    } catch (e) {
      setError(String(e))
    }
  }

  // R-412: the tracks inside an MKV/WebM, read by main (with a cache, so opening the same video again is quick).
  // R-417: reading starts as soon as the video opens; the track list comes back first and the cues are read in the
  // background with progress, so the subtitle settings usually find them ready.
  const matroska = !!file && /\.(mkv|webm)$/i.test(file.name)
  const listEmbedded = (target: string, early: boolean) =>
    window.explorer
      .request({ action: 'embeddedSubtitles', rowId: row.rowId, fileId: target, early })
      .then((result) => {
        if (mounted.current && currentFile.current === target) {
          setEmbedded((state) => ({
            fileId: target,
            status: result.embedded?.reading ? 'loading' : 'done',
            progress: result.embedded?.reading && state?.fileId === target ? state.progress : 1,
            tracks: result.embedded?.tracks ?? [],
          }))
          return result.embedded?.tracks
        }
      })
  // R-432: the track list has arrived: the track of the name (else language) picked in this folder before opens,
  // else the file's own default track. A subtitle the user already has for this file wins: one saved for it, or one
  // loaded now. A track only picked here (not by hand) is not remembered.
  const autoSelectTrack = (target: string, tracks?: EmbeddedSubtitleInfo[]) => {
    if (!tracks?.length || !mounted.current || currentFile.current !== target) return
    const details = latest.current.record?.details
    if (details?.playback?.[target]?.subtitle || subtitleLive.current) return
    const track = chooseSubtitleTrack(tracks, details?.subtitleTrack)
    if (track) void loadEmbedded(track)
  }
  // The user picked a track by hand: the folder remembers its name and language for the other videos.
  const pickEmbedded = async (track: EmbeddedSubtitleInfo) => {
    await loadEmbedded(track)
    if (!mounted.current) return
    const wanted = trackPreference(track)
    const record = latest.current.record
    const known = record?.details?.subtitleTrack
    if (
      wanted &&
      record &&
      !row.readonly &&
      (known?.name !== wanted.name || known?.language !== wanted.language)
    ) {
      await run({
        action: 'subtitleTrack',
        rowId: row.rowId,
        revision: record.revision,
        ...wanted,
      })
    }
  }
  useEffect(() => {
    if (!matroska || !file || embedded?.fileId === file.id) return
    const target = file.id
    setEmbedded({ fileId: target, status: 'loading', progress: 0, tracks: [] })
    void listEmbedded(target, true)
      .then((tracks) => autoSelectTrack(target, tracks))
      // The second answer waits for the whole read: final counts, and the chosen track in full.
      .then(() => listEmbedded(target, false))
      .then(() => {
        if (partialTrack.current) void loadEmbedded(partialTrack.current, true)
      })
      .catch((reason) => {
        if (mounted.current && currentFile.current === target) {
          setEmbedded({
            fileId: target,
            status: 'error',
            progress: 0,
            tracks: [],
            error: describeError(reason).message,
          })
        }
      })
  }, [matroska, file?.id])
  useEffect(
    () =>
      window.explorer.onSubtitleProgress((progress) => {
        if (progress.rowId !== row.rowId || progress.fileId !== currentFile.current) return
        setEmbedded((state) =>
          state?.status === 'loading' && state.fileId === progress.fileId
            ? { ...state, progress: progress.fraction }
            : state
        )
        // R-417: the chosen track fills in as it is read, at most every two seconds.
        if (partialTrack.current && Date.now() - partialRefreshed.current > 2000) {
          partialRefreshed.current = Date.now()
          void loadEmbedded(partialTrack.current, true)
        }
      }),
    [row.rowId]
  )

  // R-421: playback left the stretch of picture cues that was fetched (or comes near its end): the next one is
  // asked for, at most once per five seconds of movement.
  offsetLive.current = settings.offset
  useEffect(() => {
    const track = pictureTrack.current
    if (!pictures || !track || pictures.partial) return
    const at = time - settings.offset
    if (
      (at < pictures.from || (pictures.until !== undefined && at > pictures.until - 15)) &&
      Math.abs(Math.max(0, at) - pictureAsked.current) > 5
    ) {
      void loadPictures(track, true)
    }
  }, [time, pictures, settings.offset])

  // No subtitle at all, until one is chosen.
  const clear = () => {
    partialTrack.current = undefined
    pictureTrack.current = undefined
    setPictures(undefined)
    setSubtitle(undefined)
    setCues([])
  }
  return {
    subtitle,
    cues,
    pictures,
    settings,
    setSettings,
    embedded: matroska ? embedded : undefined,
    load,
    pickEmbedded,
    save,
    importSubtitle,
    changeSubtitleEncoding,
    clear,
    // Another video is opened.
    reset: () => {
      clear()
      setEmbedded(undefined)
    },
    refreshPartial: () => {
      if (partialTrack.current) void loadEmbedded(partialTrack.current, true)
    },
  }
}
