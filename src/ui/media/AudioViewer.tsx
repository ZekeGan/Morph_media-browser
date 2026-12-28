import { Menu, Slider } from '@mantine/core'
import { Audio, AudioPlayer } from '@videojs/react/audio'
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from 'react'

import type { MediaEntry } from '../../shared/explorer'
import { audioCoverUrl } from '../../shared/mediaUrl'

import { Icon } from '../common/icons'
import { useChangedKeys, withKey } from '../common/shortcuts'
import { fadeInPicture } from '../common/thumbMotion'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr } from '../i18n'
import { PlaybackControls, type ShuffleSwitch } from './PlaybackControls'
import { PlaybackProgress } from './PlaybackProgress'
import { type PlayingNames, playingNames } from './PlaybackTags'
import { usePlayOrder } from './playOrder'
import type { MediaControl, SoundTurn } from './soundDesk'
import { setVolume } from './soundFade'
import { SwapIcon } from './SwapIcon'
import { usePlayerKeys } from './usePlayerKeys'
import { useVideoAudio } from './useVideoAudio'

export function AudioViewer({
  background = false,
  file,
  cover,
  fallbackCover,
  covers = [],
  previous,
  next,
  first,
  startAt,
  names = playingNames(file),
  shuffle,
  turn,
  control,
}: {
  background?: boolean
  file: MediaEntry
  cover?: string
  // R-674 Order A: shared album cover fallback when neither folder banner nor embedded track cover exists.
  fallbackCover?: string
  covers?: MediaEntry[]
  previous?: () => void
  next?: () => void
  // Back to the first track of the list, for "loop all" at the end; omitted when this is the only track.
  first?: () => void
  // Seconds to start from (a podcast episode heard part of the way, R-390).
  startAt?: number
  names?: PlayingNames
  shuffle?: ShuffleSwitch
  // R-780: in the music player, which takes turns with the video player.
  turn?: SoundTurn
  control?: Ref<MediaControl>
}) {
  const order = usePlayOrder()
  const root = useRef<HTMLDivElement>(null)
  const node = useRef<HTMLAudioElement | null>(null)
  const allowed = useRef(false)
  const intent = useRef(true)
  const starting = useRef(false)
  const [paused, setPaused] = useState(true)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [error, setError] = useState('')
  const [coverError, setCoverError] = useState('')
  const [chosenCover, setChosenCover] = useState<string>()
  const [coverMenu, setCoverMenu] = useState<{ x: number; y: number }>()
  const coverButton = useRef<HTMLButtonElement>(null)
  const candidates = covers.filter((entry) =>
    /^(cover|folder|front|album)\.[^.]+$/i.test(entry.name)
  )
  const [embeddedCover, setEmbeddedCover] = useState<string>()
  const [embeddedError, setEmbeddedError] = useState('')
  const [coverLoading, setCoverLoading] = useState(!cover)
  const [fallbackFailed, setFallbackFailed] = useState(false)
  const autoCover = !coverLoading
    ? candidates.length === 1
      ? candidates[0].url
      : !fallbackFailed
        ? fallbackCover
        : undefined
    : undefined
  const coverUrl = chosenCover ?? cover ?? embeddedCover ?? autoCover
  const isAutoFallback = !chosenCover && !cover && !embeddedCover && coverUrl === fallbackCover
  useEffect(() => {
    setFallbackFailed(false)
  }, [file.url, fallbackCover])
  useEffect(() => {
    if (cover) return
    let active = true
    let url: string | undefined
    const controller = new AbortController()
    setEmbeddedCover(undefined)
    setEmbeddedError('')
    setCoverLoading(true)
    void fetch(audioCoverUrl(file.url), { signal: controller.signal })
      .then(async (response) => {
        if (response.status === 204) return
        if (!response.ok) throw new Error(tr('內嵌封面無法讀取，仍可選擇資料夾圖片'))
        const blob = await response.blob()
        if (!active) return
        url = URL.createObjectURL(blob)
        setEmbeddedCover(url)
      })
      .catch((error) => {
        if (active && error.name !== 'AbortError') setEmbeddedError(String(error.message ?? error))
      })
      .finally(() => {
        if (active) setCoverLoading(false)
      })
    return () => {
      active = false
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [file.url, cover])
  const audio = useVideoAudio()
  const live = useRef(audio)
  live.current = audio
  const start = async () => {
    const current = node.current
    const canStart = () =>
      !!current &&
      current === node.current &&
      // Paused while it was still starting: asked again, it starts anew.
      !(starting.current && !current.paused) &&
      current.isConnected &&
      allowed.current &&
      (background || !document.hidden) &&
      live.current.ready
    if (!canStart() || !current) return
    if (turn && !((await turn.ready()) && canStart() && intent.current)) return
    setVolume(current, live.current.volume)
    current.muted = live.current.muted
    starting.current = true
    try {
      await (turn ? turn.play(current) : current.play())
    } catch (reason) {
      // An abort only says that a pause or another song came in between.
      if ((reason as Error).name === 'AbortError') return
      turn?.stop()
      if (current === node.current && allowed.current && intent.current) setError(String(reason))
    } finally {
      starting.current = false
    }
  }
  const wantedUrl = useRef<string | undefined>(undefined)
  const bind = (current: HTMLAudioElement | null) => {
    const old = node.current
    if (old && old !== current) {
      old.pause()
      old.removeAttribute('src')
      old.load()
    }
    node.current = current
    // StrictMode re-attaches the same node after its src was cleared above.
    if (current && wantedUrl.current && !current.getAttribute('src')) {
      current.src = wantedUrl.current
    }
  }
  const bindRef = useRef(bind)
  wantedUrl.current = file.url
  // Keep a stable ref so ordinary state updates never detach the audio source.
  useEffect(() => {
    let alive = true
    let observed = false
    intent.current = true
    const pause = () => {
      intent.current = false
      node.current?.pause()
    }
    const visibility = () => {
      if (!background && document.hidden) pause()
    }
    const apply = (visible?: boolean) => {
      allowed.current = background || visible !== false
      if (!allowed.current) pause()
      else if (intent.current && node.current && node.current.readyState >= 1) void start()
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
    document.addEventListener('visibilitychange', visibility)
    // StrictMode replays effects without detaching the DOM ref. Only the ref
    // callback releases the source on a real detach; effect cleanup just pauses.
    return () => {
      alive = false
      allowed.current = false
      intent.current = false
      node.current?.pause()
      remove()
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [])
  useEffect(() => {
    const current = node.current
    if (!current) return
    setVolume(current, audio.volume)
    current.muted = audio.muted
    if (audio.ready && intent.current && current.readyState >= 1) void start()
  }, [audio.ready, audio.volume, audio.muted])
  const play = () => {
    setError('')
    intent.current = true
    turn?.ask()
    void start()
  }
  const pause = () => {
    intent.current = false
    node.current?.pause()
  }
  const toggle = () => {
    const current = node.current
    if (!current) return
    if (current.paused && !turn?.isWanted()) return play()
    setError('')
    turn?.stop()
    pause()
  }
  const acts = useRef({ play, pause, toggle })
  acts.current = { play, pause, toggle }
  useImperativeHandle(
    control,
    () => ({
      node: () => node.current,
      play: () => acts.current.play(),
      pause: () => acts.current.pause(),
      toggle: () => acts.current.toggle(),
    }),
    []
  )
  const skip = (seconds: number) => () => {
    const current = node.current
    if (current) {
      current.currentTime = Math.max(0, Math.min(duration, current.currentTime + seconds))
    }
  }
  const louder = (by: number) => () =>
    audio.change({ volume: Math.max(0, Math.min(1, audio.volume + by)), muted: false })
  const toggleMute = () =>
    audio.change(
      audio.volume === 0
        ? { volume: 0.5, muted: false }
        : { volume: audio.volume, muted: !audio.muted }
    )
  usePlayerKeys(
    root,
    {
      'play.toggle': toggle,
      'play.previous': previous,
      'play.next': next,
      'play.back5': skip(-5),
      'play.forward5': skip(5),
      'play.back10': skip(-10),
      'play.forward10': skip(10),
      'play.louder': louder(0.05),
      'play.quieter': louder(-0.05),
      'play.mute': toggleMute,
    },
    { isLast: turn?.isLast }
  )
  useChangedKeys()

  // R-755: covers are changed from the cover itself: right click, or the keyboard while it has the focus.
  const canChooseCover = !!cover || covers.length > 0
  const openCoverMenu = (event: { clientX: number; clientY: number }) => {
    const box = coverButton.current!.getBoundingClientRect()
    setCoverMenu({
      x: event.clientX || box.left + box.width / 2,
      y: event.clientY || box.top + box.height / 2,
    })
  }
  const chooseCover = (url?: string) => {
    setChosenCover(url)
    setCoverError('')
  }
  const closeCoverMenu = () => {
    setCoverMenu(undefined)
    coverButton.current?.focus({ preventScroll: true })
  }
  const coverPicture =
    coverUrl && coverError !== coverUrl ? (
      <img
        key={coverUrl}
        src={coverUrl}
        alt={tr('專輯封面')}
        onLoad={(event) => fadeInPicture(event.currentTarget, coverUrl)}
        onError={() => {
          if (isAutoFallback) setFallbackFailed(true)
          else setCoverError(coverUrl)
        }}
      />
    ) : coverLoading ? undefined : (
      <Icon name="music" size={80} />
    )

  return (
    <div className="audio-viewer" ref={root} tabIndex={0} aria-label={tr('音樂播放器')}>
      <AudioPlayer>
        <Audio
          ref={bindRef.current}
          src={file.url}
          controls={false}
          loop={order === 'one'}
          preload="metadata"
          onLoadedMetadata={(event) => {
            if (event.currentTarget !== node.current) return
            setDuration(event.currentTarget.duration)
            // R-390: a podcast episode goes on from where it was left, unless it was heard to the end.
            if (startAt && startAt < event.currentTarget.duration - 60) {
              event.currentTarget.currentTime = startAt
            }
            if (intent.current) void start()
          }}
          onPlay={(event) => {
            if (
              event.currentTarget !== node.current ||
              !allowed.current ||
              (!background && document.hidden) ||
              !intent.current
            ) {
              event.currentTarget.pause()
            } else setPaused(false)
          }}
          onPause={() => setPaused(true)}
          onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
          onEnded={() => {
            const isGivingWay = !!turn && !turn.isWanted()
            intent.current = false
            setPaused(true)
            // Its last moment, while a video takes the sound: the next song does not take it back.
            if (isGivingWay) return
            turn?.stop()
            if (order === 'next') next?.()
            else if (order === 'all') {
              const after = next ?? first
              if (after) after()
              else play()
            }
          }}
          onError={() => {
            intent.current = false
            turn?.stop()
            setError(tr('這首歌無法播放：格式不支援，或檔案壞了。'))
          }}
        />
      </AudioPlayer>
      <div className="audio-main">
        {canChooseCover ? (
          <button
            ref={coverButton}
            type="button"
            className="album-cover"
            title={tr('按右鍵可以換封面')}
            aria-label={tr('專輯封面')}
            aria-haspopup="menu"
            aria-expanded={!!coverMenu}
            onContextMenu={(event) => {
              event.preventDefault()
              openCoverMenu(event)
            }}
            onKeyDown={(event) => {
              if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
              event.preventDefault()
              openCoverMenu({ clientX: 0, clientY: 0 })
            }}
            // Enter and Space, not the mouse: a left click on the cover does nothing.
            onClick={(event) => event.detail === 0 && openCoverMenu(event)}
          >
            {coverPicture}
          </button>
        ) : (
          <div className="album-cover">{coverPicture}</div>
        )}
        {coverMenu && (
          <Menu
            opened
            onClose={closeCoverMenu}
            position="bottom-start"
            offset={2}
            zIndex="var(--layer-viewer-menu)"
            // Without "keydown": the key that opens the menu would count as one outside it and close it at once.
            clickOutsideEvents={['mousedown', 'touchstart']}
          >
            <Menu.Target>
              <span
                className="folder-menu-anchor"
                style={{ left: coverMenu.x, top: coverMenu.y }}
              />
            </Menu.Target>
            <Menu.Dropdown
              aria-label={tr('選擇專輯封面')}
              // Escape closes the menu only, not the player around it.
              onKeyDown={(event) => event.key === 'Escape' && event.stopPropagation()}
            >
              {cover && (
                <Menu.Item onClick={() => chooseCover()}>{tr('使用資料夾指定封面')}</Menu.Item>
              )}
              {covers.map((entry) => (
                <Menu.Item key={entry.id} onClick={() => chooseCover(entry.url)}>
                  {entry.name}
                </Menu.Item>
              ))}
            </Menu.Dropdown>
          </Menu>
        )}
        {coverUrl && coverError === coverUrl ? (
          <small role="alert">{tr('無法載入專輯封面')}</small>
        ) : (
          !coverUrl &&
          !embeddedError && (
            <small className="muted">{coverLoading ? '\u00a0' : tr('尚未設定專輯封面')}</small>
          )
        )}
        {embeddedError && !cover && !chosenCover && <small role="alert">{embeddedError}</small>}
        <div className="audio-names" data-reading={names.isReading || undefined}>
          <h2 title={names.title}>{names.title}</h2>
          {names.artist && <p title={names.artist}>{names.artist}</p>}
        </div>
        <PlaybackProgress
          time={time}
          duration={duration}
          seek={(value) => {
            if (node.current) node.current.currentTime = value
            setTime(value)
          }}
        />
        <PlaybackControls
          isLarge
          isPaused={paused}
          toggle={toggle}
          previous={previous}
          next={next}
          shuffle={shuffle}
        />
        {(error || audio.error) && <p role="alert">{error || audio.error}</p>}
      </div>
      <div className="audio-volume">
        <TipIconButton
          label={withKey(tr('靜音'), 'play.mute')}
          tooltipProps={{ zIndex: 'var(--layer-viewer-menu)' }}
          aria-label={tr('靜音')}
          variant="subtle"
          aria-pressed={audio.muted}
          onClick={toggleMute}
        >
          <SwapIcon isOn={audio.muted} on="muted" off="volume" size={16} />
        </TipIconButton>
        <Slider
          aria-label={tr('音量')}
          thumbLabel={tr('音量')}
          min={0}
          max={100}
          step={1}
          value={audio.muted ? 0 : Math.round(audio.volume * 100)}
          onChange={(volume) => audio.change({ volume: volume / 100, muted: volume === 0 })}
        />
      </div>
    </div>
  )
}
