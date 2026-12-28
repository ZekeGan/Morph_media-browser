import { Button } from '@mantine/core'
import { Video, VideoPlayer } from '@videojs/react/video'
import {
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

import type { ExplorerRequest, ExplorerResponse, MediaEntry } from '../../shared/explorer'
import type { FolderRow } from '../../shared/model'

import { Icon } from '../common/icons'
import { keyboardNavigation } from '../common/inputModality'
import { requestMemoryTrim, useActiveMedia } from '../common/memoryTrim'
import { useChangedKeys } from '../common/shortcuts'
import { t as tr, useLocale } from '../i18n'
import { podcastFolder } from '../media/podcast'
import type { MediaControl, SoundTurn } from '../media/soundDesk'
import { setVolume } from '../media/soundFade'
import { usePlayerKeys } from '../media/usePlayerKeys'
import { useVideoAudio } from '../media/useVideoAudio'
import { clockText, resumeAt, saveVideoPlace, videoPlace } from '../media/videoPlace'
import { ReaderNotice } from '../reader/ReaderNotice'
import { useVideoSubtitles } from './useVideoSubtitles'
import { type SettingsPage, VideoControls } from './VideoControls'
import { VideoPictureSubtitle } from './VideoPictureSubtitle'
import { VideoStrip } from './VideoStrip'
import { VideoSubtitleSettings } from './VideoSubtitleSettings'

// How long the icon of a key pause stays; the animation in video-player.css takes as long.
const KEY_ICON_MS = 600

type UpNext = {
  fileId: string
  nextId: string
  remaining: number
}

export function VideoViewer({
  background = false,
  row,
  entries,
  listing = false,
  run,
  busy,
  autoplay,
  autoNext,
  changeAutoNext,
  changeAutoplay,
  initialFileId,
  hideStrip = false,
  onSelected,
  previous,
  next,
  turn,
  control,
}: {
  background?: boolean
  row: FolderRow
  entries: MediaEntry[]
  // More entries are still to come.
  listing?: boolean
  run: (req: ExplorerRequest) => Promise<ExplorerResponse | undefined>
  autoplay: boolean
  hideStrip?: boolean
  onSelected?: (id: string) => void
  // The files before and after in the play queue; without them, those of this folder.
  previous?: () => void
  next?: () => void
  // R-780: in the video player, which takes turns with the music player.
  turn?: SoundTurn
  control?: Ref<MediaControl>
  initialFileId?: string

  busy: boolean
  autoNext: boolean
  changeAutoNext: (value: boolean) => Promise<boolean>
  changeAutoplay: (value: boolean) => Promise<boolean>
}) {
  useLocale()
  useActiveMedia()

  const videos = entries.filter((entry) => entry.kind === 'video')
  const subtitles = entries.filter((entry) => entry.kind === 'subtitle')

  const [fileId, setFileId] = useState(initialFileId ?? videos[0]?.id)
  const [error, setError] = useState('')
  const [failure, setFailure] = useState<{ fileId: string; probe?: string }>()
  const [files, setFiles] = useState<File[]>([])
  const [captions, setCaptions] = useState(true)

  const [settingsPage, setSettingsPage] = useState<SettingsPage>('main')
  const [dragging, setDragging] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  // R-405: the second this video resumed from, shown briefly with a way back to the start.
  const [resumed, setResumed] = useState<number>()

  const [paused, setPaused] = useState(true)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [buffered, setBuffered] = useState(0)
  const [rate, setRate] = useState(1)
  const [waiting, setWaiting] = useState(false)

  const [active, setActive] = useState(true)
  // R-764: what a key just did, shown in the middle of the picture; a new object starts it again.
  const [keyIcon, setKeyIcon] = useState<{ name: 'play' | 'pause'; at: number }>()
  const [fullscreen, setFullscreen] = useState(false)
  const [upNext, setUpNext] = useState<UpNext>()

  const [box, setBox] = useState({ bottom: 0, left: 0, width: 0, height: 0 })
  const [controlHeight, setControlHeight] = useState(80)
  const [stageSize, setStageSize] = useState({ width: 360, height: 480 })

  const viewer = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const controls = useRef<HTMLDivElement>(null)
  const strip = useRef<HTMLDivElement>(null)

  const video = useRef<HTMLVideoElement | null>(null)
  const latest = useRef(row)
  const mounted = useRef(false)
  const wantsPlayback = useRef(initialFileId ? true : autoplay)
  const pendingStart = useRef(false)
  // R-405: the latest place of the playing video and when it was last written; kept on this computer only.
  const lastPlace = useRef<
    { folder: string; fileId: string; time: number; duration: number } | undefined
  >(undefined)
  const savedAt = useRef(-1)

  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const clickTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const endedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const dormant = useRef(false)
  // Its source was released after the end: once it is back, it plays on from where the user went.
  const released = useRef(false)
  const pendingSeek = useRef<number | undefined>(undefined)
  const nextRef = useRef<UpNext | undefined>(undefined)

  const windowVisible = useRef(true)

  const audio = useVideoAudio()
  const audioLive = useRef(audio)
  const speed = useRef(rate)
  const filesLive = useRef(videos)
  const currentFile = useRef<string | undefined>(undefined)
  const previousFile = useRef<string | undefined>(fileId ?? videos[0]?.id)
  const wantedUrl = useRef<string | undefined>(undefined)

  const file = videos.find((entry) => entry.id === fileId) ?? videos[0]
  const index = videos.findIndex((entry) => entry.id === file?.id)

  latest.current = row
  audioLive.current = audio
  speed.current = rate
  filesLive.current = videos
  currentFile.current = file?.id
  wantedUrl.current = file?.url

  // R-405: remembers where this video is; written at most every 10 seconds, and when it pauses or ends. The latest
  // place is also written when the video is switched or the player closes.
  const remember = (node: HTMLVideoElement, write: boolean) => {
    const target = currentFile.current
    const duration = Number.isFinite(node.duration) ? node.duration : 0
    if (node !== video.current || !target || !duration) return
    const time = node.ended ? duration : node.currentTime
    lastPlace.current = { folder: podcastFolder(latest.current), fileId: target, time, duration }
    if (write || Math.abs(time - savedAt.current) >= 10) {
      savedAt.current = time
      saveVideoPlace(lastPlace.current.folder, target, time, duration)
    }
  }

  const countdown = (value?: UpNext) => {
    nextRef.current = value
    setUpNext(value)
  }

  const release = (node: HTMLVideoElement) => {
    node.pause()
    node.removeAttribute('src')
    node.load()
  }

  const cancelEndedRelease = () => {
    if (endedTimer.current) {
      clearTimeout(endedTimer.current)
      endedTimer.current = undefined
    }
  }

  const wakeVideo = (node: HTMLVideoElement) => {
    cancelEndedRelease()
    if (dormant.current || !node.getAttribute('src')) {
      dormant.current = false
      window.desktop?.memoryLevel?.('normal')
      if (wantedUrl.current) node.src = wantedUrl.current
    }
  }

  const bindVideo = useCallback((node: HTMLVideoElement | null) => {
    const previous = video.current
    video.current = node
    pendingStart.current = false

    if (previous && previous !== node) release(previous)

    if (node) {
      // StrictMode detaches and re-attaches the same node after release() cleared its src.
      if (wantedUrl.current && !node.getAttribute('src')) node.src = wantedUrl.current
      node.muted = true
      if (audioLive.current.ready) {
        setVolume(node, audioLive.current.volume)
        node.muted = audioLive.current.muted
      }
      node.playbackRate = speed.current
    }
  }, [])

  const hideLater = () => {
    if (hideTimer.current) clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(hideControls, 2500)
  }
  const hideControls = () => {
    // R-447: only a control reached with Tab keeps them shown; one clicked with the mouse does not.
    if (keyboardNavigation() && controls.current?.querySelector(':focus-visible')) hideLater()
    else setActive(false)
  }
  const showControls = () => {
    setActive(true)
    hideLater()
  }
  const changeDragging = useCallback((value: boolean) => {
    setDragging(value)
    if (value) return
    if (stage.current?.matches(':hover')) showControls()
    else hideControls()
  }, [])

  const playSelected = async (node: HTMLVideoElement) => {
    if (turn && !(await turn.ready())) return
    if (node !== video.current || !node.isConnected) return
    wakeVideo(node)

    if ((!background && document.hidden) || !windowVisible.current || !audioLive.current.ready) {
      pendingStart.current = true
      return
    }

    pendingStart.current = false

    try {
      await (turn ? turn.play(node) : node.play())
      if (
        node !== video.current ||
        !node.isConnected ||
        (!background && document.hidden) ||
        !windowVisible.current
      ) {
        node.pause()
      } else if (mounted.current) setError('')
    } catch (reason) {
      if (
        mounted.current &&
        node === video.current &&
        node.isConnected &&
        (reason as Error).name !== 'AbortError'
      ) {
        turn?.stop()
        if (node.error || (reason as Error).name === 'NotSupportedError') reportDecodeFailure()
        else setError(tr('無法自動播放，請按播放器的播放按鈕。'))
      }
    }
  }

  // The browser only says "cannot decode"; the file's first bytes usually say why.
  const reportDecodeFailure = () => {
    turn?.stop()
    setError(
      tr(
        '這部影片無法播放，可能是格式不支援或檔案壞了。MP4、WebM 最穩；MKV、HEVC 可以改用外部播放器開。'
      )
    )
    const target = currentFile.current
    if (!target) return
    setFailure({ fileId: target })
    void run({ action: 'fileProbe', rowId: row.rowId, fileId: target }).then((result) => {
      if (mounted.current && currentFile.current === target) {
        setFailure({ fileId: target, probe: result?.probe?.kind })
      }
    })
  }
  const failureCause = (kind?: string) =>
    ({
      zip: tr('這個檔案其實是 ZIP 壓縮檔，只是副檔名是影片；請先解壓縮。'),
      rar: tr('這個檔案其實是 RAR 壓縮檔，只是副檔名是影片；請先解壓縮。'),
      '7z': tr('這個檔案其實是 7z 壓縮檔，只是副檔名是影片；請先解壓縮。'),
      gzip: tr('這個檔案其實是壓縮檔，只是副檔名是影片；請先解壓縮。'),
      html: tr('這個檔案是網頁或文字，不是影片；可能是下載失敗，請重新下載。'),
      empty: tr('這個檔案是空的（0 位元組）；可能是下載或複製中斷。'),
    })[kind as 'zip'] ?? ''

  const togglePlay = () => {
    const node = video.current
    if (!node) return

    countdown()

    if (node.paused && !turn?.isWanted()) play()
    else {
      turn?.stop()
      pause()
    }
  }
  const play = () => {
    wantsPlayback.current = true
    turn?.ask()
    if (video.current) void playSelected(video.current)
  }
  const pause = () => {
    wantsPlayback.current = false
    pendingStart.current = false
    video.current?.pause()
  }
  const acts = useRef({ play, pause, toggle: togglePlay })
  acts.current = { play, pause, toggle: togglePlay }
  useImperativeHandle(
    control,
    () => ({
      node: () => video.current,
      play: () => acts.current.play(),
      pause: () => acts.current.pause(),
      toggle: () => acts.current.toggle(),
    }),
    []
  )

  // R-764: a key does not bring up the controls, so it does not cover the subtitles in the picture.
  const togglePlayByKey = () => {
    if (!video.current) return
    setKeyIcon({ name: video.current.paused ? 'play' : 'pause', at: performance.now() })
    togglePlay()
  }

  const selectVideo = (entry: MediaEntry) => {
    countdown()
    setMenuOpen(false)
    showControls()

    wantsPlayback.current = true

    if (entry.id === file?.id) {
      if (video.current) void playSelected(video.current)
      return
    }

    video.current?.pause()
    setFileId(entry.id)
  }

  useEffect(() => {
    if (initialFileId && initialFileId !== file?.id) {
      const next = videos.find((entry) => entry.id === initialFileId)
      if (next) selectVideo(next)
    }
  }, [initialFileId])
  useEffect(() => {
    if (file) onSelected?.(file.id)
  }, [file?.id])
  const seek = (value: number) => {
    const node = video.current
    if (!node) return
    const limit = Number.isFinite(node.duration) && node.duration > 0 ? node.duration : duration
    if (!Number.isFinite(limit) || limit <= 0) return

    countdown()
    const target = Math.max(0, Math.min(limit, value))
    if (dormant.current || !node.getAttribute('src')) {
      pendingSeek.current = target
      wakeVideo(node)
      setTime(target)
      showControls()
      return
    }
    node.currentTime = target
    setTime(node.currentTime)
    showControls()
    // R-417: a jump while the chosen embedded track is still being read moves the reading there.
    subs.refreshPartial()
  }

  // R-431: the external player (app settings; the system default without one) starts at the current position. Only
  // the row and file ids travel; main resolves the file and the program. The built-in player pauses once it started.
  const openExternal = async (entry: MediaEntry) => {
    const node = video.current
    const at = node && Number.isFinite(node.currentTime) ? node.currentTime : undefined
    const result = await run({
      action: 'openExternalPlayer',
      rowId: row.rowId,
      fileId: entry.id,
      ...(at ? { time: at } : {}),
    })
    if (result && node === video.current && !node?.paused) {
      pendingStart.current = false
      wantsPlayback.current = false
      node?.pause()
    }
  }

  const changeAudio = (volume: number, muted: boolean) => {
    audio.change({ volume, muted })
    const node = video.current
    if (node) {
      setVolume(node, volume)
      node.muted = muted
    }
    showControls()
  }

  const changeRate = (value: number) => {
    speed.current = value
    setRate(value)
    if (video.current) video.current.playbackRate = value
  }

  const openSubtitles = () => {
    countdown()
    setSettingsPage('main')
    setMenuOpen(true)
    showControls()
  }

  const toggleCaptions = () => {
    if (subtitle) setCaptions((value) => !value)
    else openSubtitles()
    showControls()
  }

  const toggleFullscreen = async () => {
    const target = viewer.current
    if (!target) return

    try {
      if (document.fullscreenElement === target) await document.exitFullscreen()
      else if (!document.fullscreenElement) {
        await target.requestFullscreen()
        if (!target.isConnected && document.fullscreenElement === target) {
          await document.exitFullscreen()
        }
      }

      if (mounted.current) showControls()
    } catch (reason) {
      if (mounted.current) setError(tr('全螢幕切換失敗：') + String(reason))
    }
  }

  useEffect(() => {
    mounted.current = true

    const target = viewer.current
    const changed = () => {
      setFullscreen(document.fullscreenElement === target)
      showControls()
    }

    document.addEventListener('fullscreenchange', changed)

    return () => {
      mounted.current = false
      pendingStart.current = false
      nextRef.current = undefined

      if (hideTimer.current) clearTimeout(hideTimer.current)
      if (clickTimer.current) clearTimeout(clickTimer.current)
      cancelEndedRelease()

      document.removeEventListener('fullscreenchange', changed)

      if (target && document.fullscreenElement === target) {
        void document.exitFullscreen().catch(() => {})
      }
    }
  }, [])

  // The place of the video that is leaving (a new one chosen, or the player closed).
  useEffect(
    () => () => {
      const place = lastPlace.current
      lastPlace.current = undefined
      savedAt.current = -1
      if (place) saveVideoPlace(place.folder, place.fileId, place.time, place.duration)
    },
    [file?.id]
  )
  useEffect(() => {
    if (resumed === undefined) return
    const timer = setTimeout(() => setResumed(undefined), 4000)
    return () => clearTimeout(timer)
  }, [resumed])
  useEffect(() => {
    if (!keyIcon) return
    const timer = setTimeout(() => setKeyIcon(undefined), KEY_ICON_MS)
    return () => clearTimeout(timer)
  }, [keyIcon])

  const subs = useVideoSubtitles({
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
  })
  const { subtitle, cues, pictures, settings } = subs

  useEffect(() => {
    if (previousFile.current === file?.id) {
      showControls()
      return
    }
    previousFile.current = file?.id
    cancelEndedRelease()
    dormant.current = false
    pendingSeek.current = undefined
    setResumed(undefined)
    subs.reset()
    setError('')
    setFailure(undefined)
    setTime(0)
    setDuration(0)
    setBuffered(0)
    setFiles([])
    setPaused(true)
    setWaiting(false)
    countdown()
    setMenuOpen(false)
    showControls()
  }, [file?.id])

  useEffect(() => {
    wantsPlayback.current = !!initialFileId || autoplay
    if (!autoplay) pendingStart.current = false
  }, [autoplay])

  useEffect(() => {
    const node = video.current
    if (!node) return
    // R-665: VideoViewer comes with its first use, so a local media error can arrive before effects run.
    if (node.error) {
      reportDecodeFailure()
      return
    }
    if (!audio.ready) return

    setVolume(node, audio.volume)
    node.muted = audio.muted

    if ((pendingStart.current || (wantsPlayback.current && node.paused)) && node.readyState >= 1) {
      void playSelected(node)
    }
  }, [audio.ready, file?.id])

  // Changed in the other player.
  useEffect(() => {
    const node = video.current
    if (!node || !audio.ready) return
    setVolume(node, audio.volume)
    node.muted = audio.muted
  }, [audio.volume, audio.muted])

  useEffect(() => {
    const visibility = () => {
      if (!background && document.hidden) {
        wantsPlayback.current = false
        pendingStart.current = false
        video.current?.pause()
        countdown()
      }
    }

    document.addEventListener('visibilitychange', visibility)
    return () => document.removeEventListener('visibilitychange', visibility)
  }, [])

  useEffect(() => {
    let alive = true
    let observed = false

    const apply = (visible: boolean | undefined) => {
      windowVisible.current = background || visible !== false

      if (!background && visible === false) {
        wantsPlayback.current = false
        pendingStart.current = false
        video.current?.pause()
        countdown()
      }
    }

    const remove = window.desktop.onWindowState((state) => {
      observed = true
      apply(state.visible)
    })

    void window.desktop
      .windowAction('state')
      .then((state) => {
        if (alive && !observed) apply(state.visible)
      })
      .catch(() => {})

    return () => {
      alive = false
      remove()
    }
  }, [])

  useEffect(() => {
    const update = () => {
      const node = video.current
      const container = stage.current
      if (!node || !container) return

      const bounds = container.getBoundingClientRect()
      const ratio = (node.videoWidth || 16) / (node.videoHeight || 9)
      const width = Math.min(bounds.width, bounds.height * ratio)
      const height = width / ratio

      setStageSize({ width: bounds.width, height: bounds.height })
      setBox({
        left: (bounds.width - width) / 2,
        bottom: (bounds.height - height) / 2,
        width,
        height,
      })
      setControlHeight(controls.current?.getBoundingClientRect().height ?? 80)
    }

    const node = video.current
    const observer = new ResizeObserver(update)

    if (stage.current) observer.observe(stage.current)
    if (controls.current) observer.observe(controls.current)

    node?.addEventListener('loadedmetadata', update)
    update()

    return () => {
      observer.disconnect()
      node?.removeEventListener('loadedmetadata', update)
    }
  }, [file?.id])

  useEffect(() => {
    if (menuOpen) countdown()
    showControls()
  }, [menuOpen])

  useEffect(() => {
    if (!autoNext) countdown()
  }, [autoNext])

  useEffect(() => {
    if (!upNext || !autoNext) return

    const timer = setInterval(() => {
      const current = nextRef.current
      const list = filesLive.current

      if (
        !current ||
        (!background && document.hidden) ||
        !windowVisible.current ||
        current.fileId !== currentFile.current
      ) {
        countdown()
        return
      }

      const next = list[list.findIndex((entry) => entry.id === current.fileId) + 1]

      if (!next || next.id !== current.nextId) {
        countdown()
        return
      }

      if (current.remaining > 1) countdown({ ...current, remaining: current.remaining - 1 })
      else {
        countdown()
        selectVideo(next)
      }
    }, 1000)

    return () => clearInterval(timer)
  }, [upNext?.fileId, autoNext])

  useEffect(() => {
    const element = strip.current
    if (!element) return

    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || element.scrollWidth <= element.clientWidth) return

      const delta =
        (Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY) *
        (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientWidth : 1)
      const next = Math.max(
        0,
        Math.min(element.scrollWidth - element.clientWidth, element.scrollLeft + delta)
      )

      if (next !== element.scrollLeft) {
        event.preventDefault()
        element.scrollLeft = next
      }
    }

    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [entries])

  const neighbour = (delta: number) => {
    if (background) return undefined
    const entry = videos[videos.findIndex((item) => item.id === file?.id) + delta]
    return entry && (() => selectVideo(entry))
  }
  const goPrevious = previous ?? neighbour(-1)
  const goNext = next ?? neighbour(1)
  const skip = (seconds: number) => () => video.current && seek(video.current.currentTime + seconds)
  const louder = (by: number) => () =>
    changeAudio(Math.max(0, Math.min(1, audio.volume + by)), false)
  const shown = (action: (() => unknown) | undefined) =>
    action &&
    (() => {
      showControls()
      action()
    })
  usePlayerKeys(
    viewer,
    {
      'play.toggle': togglePlayByKey,
      'play.previous': shown(goPrevious),
      'play.next': shown(goNext),
      'play.back5': shown(skip(-5)),
      'play.forward5': shown(skip(5)),
      'play.back10': shown(skip(-10)),
      'play.forward10': shown(skip(10)),
      'play.louder': shown(louder(0.05)),
      'play.quieter': shown(louder(-0.05)),
      'play.mute': shown(() =>
        changeAudio(audio.volume || 0.5, audio.volume === 0 ? false : !audio.muted)
      ),
      'play.captions': shown(toggleCaptions),
      'play.fullscreen': shown(toggleFullscreen),
    },
    { paused: menuOpen, isLast: turn?.isLast }
  )
  useChangedKeys()

  const controlsVisible = active || dragging || menuOpen || !!error || !!upNext

  // A clicked button that hides would drop the focus, and the keys of a player on a folder page with it.
  useLayoutEffect(() => {
    if (!controlsVisible && controls.current?.contains(document.activeElement)) {
      stage.current?.focus({ preventScroll: true })
    }
  }, [controlsVisible])

  const visible = captions
    ? cues
        .filter((cue) => time >= cue.start + settings.offset && time < cue.end + settings.offset)
        .map((cue) => cue.text)
        .join('\n')
    : ''

  // R-421: the picture cue on screen; of two that overlap, the later one.
  const pictureCue =
    captions && pictures
      ? pictures.cues
          .filter((cue) => time >= cue.start + settings.offset && time < cue.end + settings.offset)
          .pop()
      : undefined

  const upcoming = videos.find((entry) => entry.id === upNext?.nextId)

  if (!file) return <div className="video-empty">{tr('此資料夾沒有直接影片')}</div>

  return (
    <div className="video-viewer" ref={viewer}>
      <div
        className="video-stage custom-video-stage"
        ref={stage}
        tabIndex={0}
        aria-label={tr('影片播放器')}
        onFocusCapture={(event) => {
          if (event.target !== stage.current || keyboardNavigation()) showControls()
        }}
        // Hidden controls cannot take the focus: they are back before Tab moves on.
        onKeyDownCapture={(event) => {
          if (event.key === 'Tab') showControls()
        }}
        onPointerMove={showControls}
        onPointerDown={showControls}
        onPointerLeave={(event) => {
          if (event.pointerType === 'mouse') hideControls()
        }}
        onDoubleClick={(event) => {
          if (event.target === video.current || event.target === stage.current) {
            if (clickTimer.current) clearTimeout(clickTimer.current)
            void toggleFullscreen()
          }
        }}
        onDragOver={(event) => {
          if (
            event.dataTransfer.types.includes('Files') ||
            event.dataTransfer.types.includes('application/x-media-subtitle')
          ) {
            event.preventDefault()
          }
        }}
        onDrop={(event) => {
          event.preventDefault()
          const id = event.dataTransfer.getData('application/x-media-subtitle')
          if (id) {
            const entry = subtitles.find((item) => item.id === id)
            if (entry) void subs.load(entry)
          } else {
            const incoming = [...event.dataTransfer.files]
            setFiles(incoming)
            if (incoming.length > 1) openSubtitles()
            if (incoming.length === 1) void subs.load(undefined, incoming[0])
          }
        }}
      >
        <VideoPlayer key={file.id}>
          <Video
            ref={bindVideo}
            src={file.url}
            playsInline
            autoPlay={false}
            controls={false}
            preload="metadata"

            onClick={() => {
              if (clickTimer.current) clearTimeout(clickTimer.current)
              clickTimer.current = setTimeout(togglePlay, 200)
            }}

            onPlay={(event) => {
              if (
                event.currentTarget !== video.current ||
                !event.currentTarget.isConnected ||
                (!background && document.hidden) ||
                !windowVisible.current
              ) {
                event.currentTarget.pause()
              } else {
                cancelEndedRelease()
                dormant.current = false
                setPaused(false)
                countdown()
              }
            }}

            onPause={(event) => {
              if (event.currentTarget !== video.current) return
              setPaused(true)
              remember(event.currentTarget, true)
            }}
            onTimeUpdate={(event) => {
              if (event.currentTarget !== video.current) return
              setTime(event.currentTarget.currentTime)
              remember(event.currentTarget, false)
            }}

            onLoadedMetadata={(event) => {
              const node = event.currentTarget
              if (node !== video.current) return
              setDuration(Number.isFinite(node.duration) ? node.duration : 0)
              node.playbackRate = speed.current
              if (pendingSeek.current !== undefined) {
                const target = Math.max(0, Math.min(node.duration || 0, pendingSeek.current))
                pendingSeek.current = undefined
                node.currentTime = target
                setTime(target)
              } else {
                // R-405: goes on from where it was left, unless it was watched to the end.
                const at = resumeAt(videoPlace(podcastFolder(latest.current), file.id))
                if (at > 0 && at < node.duration) {
                  node.currentTime = at
                  setTime(at)
                  setResumed(at)
                }
              }
              if (wantsPlayback.current) {
                if (released.current) turn?.ask()
                void playSelected(node)
              }
              released.current = false
            }}

            onDurationChange={(event) => {
              if (
                event.currentTarget === video.current &&
                !dormant.current &&
                event.currentTarget.getAttribute('src')
              ) {
                setDuration(
                  Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0
                )
              }
            }}

            onProgress={(event) => {
              const node = event.currentTarget
              if (node === video.current && node.buffered.length) {
                setBuffered(node.buffered.end(node.buffered.length - 1))
              }
            }}

            onWaiting={() => setWaiting(true)}
            onPlaying={() => setWaiting(false)}
            onCanPlay={() => setWaiting(false)}

            onEnded={(event) => {
              if (event.currentTarget !== video.current) return
              setPaused(true)
              setWaiting(false)
              remember(event.currentTarget, true)
              const next = videos[index + 1]
              if (
                autoNext &&
                !menuOpen &&
                !(!background && document.hidden) &&
                windowVisible.current &&
                next
              ) {
                countdown({ fileId: file.id, nextId: next.id, remaining: 5 })
              } else if (background) {
                // R-634: once a mini/background video finishes and sits idle, release its 1080p decoder and GPU
                // surfaces so memory returns to baseline; clicking play or scrubbing reloads seamlessly.
                cancelEndedRelease()
                const finished = event.currentTarget
                endedTimer.current = setTimeout(() => {
                  endedTimer.current = undefined
                  if (
                    mounted.current &&
                    finished === video.current &&
                    finished.ended &&
                    finished.paused &&
                    !nextRef.current
                  ) {
                    dormant.current = true
                    released.current = true
                    release(finished)
                    requestMemoryTrim(300, true)
                  }
                }, 2000)
              }
            }}

            onError={(event) => {
              if (
                event.currentTarget === video.current &&
                !dormant.current &&
                event.currentTarget.getAttribute('src')
              ) {
                countdown()
                setWaiting(false)
                reportDecodeFailure()
              }
            }}
          />
        </VideoPlayer>

        {visible && (
          <div
            className="subtitle-overlay"
            style={{
              left: box.left,
              width: box.width || '100%',
              bottom: Math.max(
                box.bottom + (box.height * settings.bottom) / 100,
                controlsVisible ? controlHeight + 8 : 8
              ),
              fontSize: settings.size,
              color: settings.color,
            }}
          >
            <span style={{ background: settings.background + 'c0' }}>{visible}</span>
          </div>
        )}

        {pictures && box.width > 0 && (
          <VideoPictureSubtitle
            key={pictures.token}
            width={pictures.width}
            height={pictures.height}
            palette={pictures.palette}
            cue={pictureCue}
            box={box}
          />
        )}

        <ReaderNotice open={resumed !== undefined}>
          {() => (
            <>
              <span>{tr('從 {0} 繼續', clockText(resumed!))}</span>
              <Button
                size="compact-xs"
                variant="subtle"
                onClick={() => {
                  setResumed(undefined)
                  seek(0)
                }}
              >
                {tr('從頭開始')}
              </Button>
            </>
          )}
        </ReaderNotice>

        {waiting && !paused && !error && (
          <div className="video-waiting" role="status">
            {tr('影片緩衝中…')}
          </div>
        )}

        {keyIcon && (
          <div key={keyIcon.at} className="video-key-icon" data-icon={keyIcon.name} aria-hidden>
            <Icon name={keyIcon.name} size={28} />
          </div>
        )}

        {(error || audio.error) && (
          <div className="video-error" role="alert">
            {failure && failure.fileId === file?.id && failureCause(failure.probe)
              ? failureCause(failure.probe)
              : error || audio.error}
            {failure && failure.fileId === file?.id && file && (
              <div className="video-error-actions">
                <button
                  type="button"
                  onClick={() =>
                    void run({ action: 'openFile', rowId: row.rowId, fileId: file.id })
                  }
                >
                  {tr('用系統預設播放器開啟')}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void run({ action: 'revealFile', rowId: row.rowId, fileId: file.id })
                  }
                >
                  {tr('在檔案總管顯示')}
                </button>
              </div>
            )}
          </div>
        )}

        {upNext && upcoming && (
          <div className="video-up-next" role="status">
            <strong>{tr('{0} 秒後播放下一部', upNext.remaining)}</strong>
            <span title={upcoming.name}>{upcoming.name}</span>
            <div>
              <button type="button" onClick={() => countdown()}>
                {tr('取消接續播放')}
              </button>
              <button type="button" onClick={() => selectVideo(upcoming)}>
                {tr('立即播放')}
              </button>
            </div>
          </div>
        )}

        <VideoControls
          controls={controls}
          stage={stage}
          panelHeight={Math.max(80, Math.min(480, stageSize.height - controlHeight - 20))}
          panelWidth={Math.max(200, Math.min(320, stageSize.width - 24))}
          interacting={changeDragging}
          visible={controlsVisible}
          paused={paused}
          time={time}
          duration={duration}
          buffered={buffered}
          volume={audio.volume}
          muted={audio.muted}
          rate={rate}
          audioReady={audio.ready}
          fullscreen={fullscreen}
          canPrevious={!!goPrevious}
          canNext={!!goNext}
          menuOpen={menuOpen}
          menu={(opened) => {
            if (opened) setSettingsPage('main')
            setMenuOpen(opened)
          }}
          page={settingsPage}
          changePage={setSettingsPage}
          play={togglePlay}
          seek={seek}
          audio={changeAudio}
          speed={changeRate}
          previous={() => goPrevious?.()}
          next={() => goNext?.()}
          subtitleSettings={(panel) => (
            <VideoSubtitleSettings
              panel={panel}
              page={settingsPage}
              openLook={() => setSettingsPage('look')}
              video={file.name}
              captions={captions}
              toggleCaptions={toggleCaptions}
              error={error}
              subtitle={subtitle}
              picture={!!pictures}
              files={files}
              subtitles={subtitles}
              embedded={subs.embedded}
              loadEmbedded={subs.pickEmbedded}
              settings={settings}
              changed={subs.changed}
              customized={subs.customized}
              readonly={row.readonly}
              load={subs.load}
              save={subs.save}
              reset={subs.resetSettings}
              importSubtitle={subs.importSubtitle}
              changeEncoding={subs.changeSubtitleEncoding}
              setSettings={subs.setSettings}
            />
          )}
          full={() => void toggleFullscreen()}
          external={file ? () => void openExternal(file) : undefined}
        />
      </div>

      <VideoStrip
        hideStrip={hideStrip}
        strip={strip}
        videos={videos}
        file={file}
        selectVideo={selectVideo}
      />
    </div>
  )
}
