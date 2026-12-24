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
import {
  matchingSubtitles,
  subtitleFileLanguage,
  subtitleLanguages,
} from '../../shared/subtitleMatch'
import { type Cue, parseSubtitles } from '../../shared/subtitles'
import { chooseSubtitleTrack, trackPreference } from '../../shared/subtitleTrack'

import { currentLocale } from '../i18n'
import { describeError } from '../notices/errors'
import { embeddedLabel } from './embeddedLabel'
import type { EmbeddedState } from './VideoSubtitleSettings'

// R-723: the language of the subtitle last picked by hand, kept on this computer only.
const languageKey = 'morph.subtitleLanguage'
const lastLanguage = () => {
  try {
    return localStorage.getItem(languageKey) ?? undefined
  } catch {
    return undefined
  }
}
const rememberLanguage = (language: string | undefined) => {
  if (!language) return
  try {
    localStorage.setItem(languageKey, language)
  } catch {
    // Without storage the interface language decides.
  }
}
const wantedLanguages = () => {
  const own = subtitleLanguages(currentLocale())
  const last = lastLanguage()
  return last ? [last, ...own.filter((language) => language !== last)] : own
}
// What is asked of the backend: "utf-8" lets it tell the encoding from the file.
const wire = (encoding: SubtitlePrefs['encoding']) => (encoding === 'utf-8' ? 'auto' : encoding)
// As the record keeps them (see SubtitlePrefs.encoding).
const storable = (settings: SubtitlePrefs): SubtitlePrefs =>
  settings.encoding === 'gbk' ? { ...settings, encoding: 'utf-8' } : settings
const same = (a: SubtitlePrefs, b: SubtitlePrefs) =>
  (Object.keys(b) as (keyof SubtitlePrefs)[]).every((key) => a[key] === b[key])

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
  listing,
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
  // More of the folder's files are still to come.
  listing: boolean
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

  const [settings, setSettings] = useState(defaultSubtitle)
  const saving = useRef(false)

  // R-723: counts what the user did about subtitles; what loads by itself gives way to it.
  const byHand = useRef(0)
  // The video that is open: its embedded tracks once known, what was tried, and whether its subtitle is settled (one
  // was loaded, or the user chose).
  const opening = useRef<{
    fileId?: string
    tracks?: EmbeddedSubtitleInfo[]
    tried: Set<string>
    busy: boolean
    settled: boolean
  }>({ tried: new Set(), busy: false, settled: false })
  const [picked, setPicked] = useState(false)
  const pickedByHand = () => {
    byHand.current++
    opening.current.settled = true
  }

  // The record as it was last written: the play queue keeps the folder as it was when the video was opened.
  const written = useRef<FolderRow | undefined>(undefined)
  const recordNow = () => {
    const known = latest.current
    const newer =
      written.current?.rowId === known.rowId &&
      (written.current.record?.revision ?? 0) > (known.record?.revision ?? 0)
    return newer ? written.current!.record : known.record
  }
  const wrote = (result: ExplorerResponse | undefined) => {
    const rows = result?.snapshot?.structure ?? result?.snapshot?.rows
    written.current = rows?.find((one) => one.rowId === row.rowId) ?? written.current
  }
  const savedPlayback = (fileId = file?.id) => recordNow()?.details?.playback?.[fileId ?? '']
  const savedSettings = (token: string, fileId?: string) => ({
    ...defaultSubtitle(),
    ...savedPlayback(fileId)?.settings?.[token],
  })

  const save = async () => {
    const record = recordNow()
    if (!file || !subtitle || row.readonly || !record || saving.current) return

    saving.current = true

    try {
      const result = await run({
        action: 'playback',
        rowId: row.rowId,
        revision: record.revision,
        fileId: file.id,
        time: 0,
        subtitle: subtitle.token,
        settings: storable(settings),
      })
      wrote(result)
      // Without an answer nothing was written (the app says why), so there is still something to save.
      if (result && mounted.current) setPicked(false)
    } catch (reason) {
      if (mounted.current) setError(describeError(reason).message)
    } finally {
      saving.current = false
    }
  }

  // `auto`: loaded by itself, so subtitles the user has hidden stay hidden.
  const apply = (value: ExplorerResponse['subtitle'], auto = false) => {
    if (!value) return
    if (!value.partial) partialTrack.current = undefined
    pictureTrack.current = undefined
    setPictures(undefined)

    try {
      // R-417: an embedded track still being read may have nothing yet near the start.
      const parsed = value.partial && !value.text.trim() ? [] : parseSubtitles(value.text)
      setCues(parsed)
      setSubtitle(value)
      setPicked(!auto)
      if (!auto) setCaptions(true)
      setSettings(savedSettings(value.token, currentFile.current))
      if (!auto) setError('')
    } catch (reason) {
      if (auto) throw reason
      setError(String(reason))
    }
  }

  const readFile = (entry: MediaEntry, fileId: string | undefined) =>
    window.explorer.request({
      action: 'subtitle',
      rowId: row.rowId,
      fileId: entry.id,
      encoding: wire(savedSettings(entry.id, fileId).encoding),
    })

  const load = async (entry?: MediaEntry, external?: File) => {
    const target = currentFile.current
    // Closing the file dialog without a choice changes nothing.
    if (entry || external) pickedByHand()

    try {
      const result = external
        ? await window.explorer.dropSubtitle(row.rowId, external)
        : entry
          ? await readFile(entry, target)
          : await window.explorer.request({ action: 'chooseSubtitle', rowId: row.rowId })
      if (!mounted.current || currentFile.current !== target) return
      if (result.subtitle) pickedByHand()
      apply(result.subtitle)
      if (file && result.subtitle) {
        rememberLanguage(subtitleFileLanguage(file.name, result.subtitle.name))
      }
    } catch (reason) {
      if (mounted.current && currentFile.current === target) setError(String(reason))
    }
  }
  // R-412: one embedded track; main returns it as SRT text, so it loads like a subtitle file.
  // R-417: while the video is still being read, main gives the cues read so far (partial) and reads near the
  // playback time first; the track is fetched again as reading goes on (refresh keeps the subtitle settings).
  const loadEmbedded = async (track: EmbeddedSubtitleInfo, refresh = false, auto = false) => {
    if (track.picture) return loadPictures(track, refresh, auto)
    const chosen = byHand.current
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
      if (auto && byHand.current !== chosen) return
      const value = { ...result.subtitle, name: embeddedLabel(track) }
      partialTrack.current = value.partial ? track : undefined
      if (!refresh) apply(value, auto)
      else {
        setCues(value.text.trim() ? parseSubtitles(value.text) : [])
        setSubtitle(value)
      }
    } catch (reason) {
      if (auto) throw reason
      if (mounted.current && currentFile.current === target) setError(describeError(reason).message)
    }
  }
  // R-421: a picture (VobSub) track. Main answers with the cues around the asked time only, so this is asked again
  // as playback moves on (refresh), and while the video is still being read like a text track.
  const loadPictures = async (track: EmbeddedSubtitleInfo, refresh = false, auto = false) => {
    const target = currentFile.current
    if (!target) return
    const chosen = byHand.current
    const token = 'emb-' + track.number
    const saved = savedSettings(token, target)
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
      if (auto && byHand.current !== chosen) return
      const value = { ...result.pictures, name: embeddedLabel(track) }
      partialTrack.current = value.partial ? track : undefined
      pictureTrack.current = track
      if (!refresh) {
        setCues([])
        setSubtitle({ token, name: value.name, text: '', portable: false })
        setPicked(!auto)
        if (!auto) setCaptions(true)
        setSettings(saved)
        if (!auto) setError('')
      }
      setPictures(value)
    } catch (reason) {
      if (auto) throw reason
      if (mounted.current && currentFile.current === target) setError(describeError(reason).message)
    }
  }
  const importSubtitle = async () => {
    if (!subtitle) return
    const target = currentFile.current
    pickedByHand()
    try {
      const result = await run({
        action: 'subtitle',
        rowId: row.rowId,
        externalToken: subtitle.token,
        import: true,
        encoding: wire(settings.encoding),
      })
      wrote(result)
      if (mounted.current && currentFile.current === target) apply(result?.subtitle)
    } catch (reason) {
      if (mounted.current && currentFile.current === target) setError(describeError(reason).message)
    }
  }

  const changeSubtitleEncoding = async (v: string | null) => {
    if (!subtitle || !v) return
    const target = currentFile.current
    pickedByHand()
    try {
      const result = await window.explorer.request({
        action: 'subtitle',
        rowId: row.rowId,
        ...(subtitles.some((s) => s.id === subtitle.token)
          ? { fileId: subtitle.token }
          : { externalToken: subtitle.token }),
        encoding: wire(v as SubtitlePrefs['encoding']),
      })
      if (result.subtitle && mounted.current && currentFile.current === target) {
        const parsed = parseSubtitles(result.subtitle.text)
        setCues(parsed)
        setSubtitle(result.subtitle)
        setSettings((s) => ({ ...s, encoding: v as SubtitlePrefs['encoding'] }))
      }
    } catch (e) {
      if (mounted.current && currentFile.current === target) setError(String(e))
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
  // R-723: a video opens with the subtitle saved for it, else the file beside it with its name, else an embedded track:
  // the one of the name (else language) picked in this folder before, else the video's own default (R-432). Asked again
  // when more of the folder is listed and when the tracks are known. What cannot be read is passed over without a word;
  // what is loaded here is not remembered.
  const openSubtitle = async (target: string) => {
    const state = opening.current
    const live = () =>
      mounted.current && currentFile.current === target && opening.current === state
    while (live() && !state.settled && !state.busy) {
      const saved = savedPlayback(target)?.subtitle
      const fresh = (id: string | undefined) => !!id && !state.tried.has(id)
      const embeddedSaved = fresh(saved) && saved!.startsWith('emb-')
      // The tracks of this video are not known yet, and the saved subtitle is one of them.
      if (embeddedSaved && matroska && !state.tracks) return
      const savedFile = subtitlesLive.current.find((one) => one.id === saved && fresh(one.id))
      // The saved subtitle, or a better one, may be among the files still to come.
      if (listingLive.current && !savedFile && !embeddedSaved) return
      const beside = matchingSubtitles(file!.name, subtitlesLive.current, wantedLanguages())
      const entry = savedFile ?? beside.find((one) => fresh(one.id))
      const track = embeddedSaved
        ? state.tracks?.find((one) => 'emb-' + one.number === saved)
        : entry
          ? undefined
          : chooseSubtitleTrack(state.tracks ?? [], recordNow()?.details?.subtitleTrack)
      const id = track ? 'emb-' + track.number : entry?.id
      if (embeddedSaved && !track) {
        state.tried.add(saved!)
        continue
      }
      if (!fresh(id)) return
      state.tried.add(id!)
      state.busy = true
      const chosen = byHand.current
      try {
        if (track) await loadEmbedded(track, false, true)
        else {
          const result = await readFile(entry!, target)
          if (live() && byHand.current === chosen) apply(result.subtitle, true)
        }
        state.settled = true
      } catch {
        // The next best is tried.
      } finally {
        state.busy = false
      }
    }
  }
  const subtitlesLive = useRef(subtitles)
  subtitlesLive.current = subtitles
  const listingLive = useRef(listing)
  listingLive.current = listing
  const beside = file
    ? matchingSubtitles(file.name, subtitles, [])
        .map((one) => one.id)
        .join('\n')
    : ''
  useEffect(() => {
    if (!file) return
    if (opening.current.fileId !== file.id) {
      opening.current = { fileId: file.id, tried: new Set(), busy: false, settled: false }
    }
    void openSubtitle(file.id)
  }, [file?.id, beside, listing])
  // The user picked a track by hand: the folder remembers its name and language for the other videos.
  const pickEmbedded = async (track: EmbeddedSubtitleInfo) => {
    pickedByHand()
    rememberLanguage(subtitleLanguages(track.language)[0])
    await loadEmbedded(track)
    if (!mounted.current) return
    const wanted = trackPreference(track)
    const record = recordNow()
    const known = record?.details?.subtitleTrack
    if (
      wanted &&
      record &&
      !row.readonly &&
      (known?.name !== wanted.name || known?.language !== wanted.language)
    ) {
      try {
        wrote(
          await run({
            action: 'subtitleTrack',
            rowId: row.rowId,
            revision: record.revision,
            ...wanted,
          })
        )
      } catch (reason) {
        if (mounted.current) setError(describeError(reason).message)
      }
    }
  }
  useEffect(() => {
    if (!matroska || !file || embedded?.fileId === file.id) return
    const target = file.id
    setEmbedded({ fileId: target, status: 'loading', progress: 0, tracks: [] })
    void listEmbedded(target, true)
      .then((tracks) => {
        if (opening.current.fileId !== target) return
        opening.current.tracks = tracks ?? []
        void openSubtitle(target)
      })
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
          if (opening.current.fileId === target && !opening.current.tracks) {
            opening.current.tracks = []
            void openSubtitle(target)
          }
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
    setPicked(false)
  }
  const kept = subtitle && savedSettings(subtitle.token)
  // R-724: something to save: other settings than those kept for this subtitle, or a subtitle picked by hand that this
  // video would not open with by itself. One from outside the folder cannot be found again, so it is not offered.
  const changed =
    !!subtitle &&
    (!same(storable(settings), kept!) ||
      (picked &&
        !subtitle.token.startsWith('ext-') &&
        subtitle.token !== savedPlayback()?.subtitle))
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
    changed,
    customized: !!subtitle && !same(settings, defaultSubtitle()),
    resetSettings: () => {
      const encoding = settings.encoding
      setSettings(defaultSubtitle())
      if (encoding !== 'utf-8') void changeSubtitleEncoding('utf-8')
    },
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
