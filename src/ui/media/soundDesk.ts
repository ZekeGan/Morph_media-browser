// Which of the two players sounds (R-780). Only one ever does: the other fades out, pauses in its place, and only then
// the new one starts, growing louder. Ordinary playing and pausing goes through here too, but without a fade.
import type { PanelKind } from '../../shared/requests'

import { fadeSound, setSoundPart } from './soundFade'

export type PlayerKind = PanelKind

export const otherKind = (kind: PlayerKind): PlayerKind => (kind === 'audio' ? 'video' : 'audio')

// About one second together.
const FADE_OUT = 300
const FADE_IN = 700
// What is still on its way to the speakers after a pause must not be heard at the full volume again.
const RESTORE_AFTER = 100

// What a viewer lets others do with its player.
export interface MediaControl {
  node: () => HTMLMediaElement | null
  play: () => void
  pause: () => void
  toggle: () => void
}

// What a viewer in a queue player asks before it makes a sound; one on a folder page has none.
export interface SoundTurn {
  // This player is to sound: the other one gives way.
  ask: () => void
  // Resolves once the other is silent; false when this one is not to sound (any more).
  ready: () => Promise<boolean>
  play: (node: HTMLMediaElement) => Promise<void>
  // Paused by the user, or at its end.
  stop: () => void
  isWanted: () => boolean
  // The player that sounded last takes Space and the media keys from everywhere.
  isLast: () => boolean
}

interface Seat {
  // It plays, or will as soon as it can.
  isWanted: boolean
  // Its next start fades in.
  isSoft: boolean
  control: MediaControl | null
}

export type SoundDesk = ReturnType<typeof createSoundDesk>

export function createSoundDesk(onLast: (kind: PlayerKind) => void) {
  const seats: Record<PlayerKind, Seat> = {
    audio: { isWanted: false, isSoft: false, control: null },
    video: { isWanted: false, isSoft: false, control: null },
  }
  let last: PlayerKind = 'audio'
  let quiet: Promise<void> = Promise.resolve()
  // The music was playing when a video took the sound: it goes on when the video is closed.
  let isMusicWaiting = false

  const choose = (kind: PlayerKind) => {
    last = kind
    onLast(kind)
  }

  const silence = async (kind: PlayerKind) => {
    const { control } = seats[kind]
    const node = control?.node()
    // Asked back half way: it never paused.
    if (node && !node.paused && !(await fadeSound(node, 0, FADE_OUT))) return
    if (seats[kind].isWanted) return
    control?.pause()
    if (node) setTimeout(() => node.paused && setSoundPart(node, 1), RESTORE_AFTER)
  }

  const ask = (kind: PlayerKind) => {
    const seat = seats[kind]
    const other = seats[otherKind(kind)]
    if (kind === 'audio') isMusicWaiting = false
    if (other.isWanted) {
      other.isWanted = false
      other.isSoft = false
      seat.isSoft = true
      if (kind === 'video') isMusicWaiting = true
    }
    seat.isWanted = true
    quiet = silence(otherKind(kind))
    // It was fading out itself.
    const node = seat.control?.node()
    if (node && !node.paused) void fadeSound(node, 1, FADE_IN)
    choose(kind)
  }

  const ready = async (kind: PlayerKind) => {
    let waited: Promise<void> | undefined
    while (waited !== quiet) {
      waited = quiet
      await waited
    }
    return seats[kind].isWanted
  }

  const play = async (kind: PlayerKind, node: HTMLMediaElement) => {
    const seat = seats[kind]
    const { isSoft } = seat
    seat.isSoft = false
    if (node.paused) setSoundPart(node, isSoft ? 0 : 1)
    try {
      await node.play()
    } catch (reason) {
      setSoundPart(node, 1)
      throw reason
    }
    if (isSoft && seat.isWanted) void fadeSound(node, 1, FADE_IN)
  }

  const stop = (kind: PlayerKind) => {
    seats[kind].isWanted = false
    if (kind === 'audio') isMusicWaiting = false
  }

  // The player was closed, its element is already silent.
  const leave = (kind: PlayerKind) => {
    const isMusicNext = kind === 'video' && isMusicWaiting
    stop(kind)
    seats[kind].isSoft = false
    if (last === kind) choose(otherKind(kind))
    if (!isMusicNext) return
    seats.audio.isSoft = true
    ask('audio')
    seats.audio.control?.play()
  }

  const turnOf = (kind: PlayerKind): SoundTurn => ({
    ask: () => ask(kind),
    ready: () => ready(kind),
    play: (node) => play(kind, node),
    stop: () => stop(kind),
    isWanted: () => seats[kind].isWanted,
    isLast: () => last === kind,
  })

  const attach = (kind: PlayerKind) => (control: MediaControl | null) => {
    seats[kind].control = control
  }

  return {
    turns: { audio: turnOf('audio'), video: turnOf('video') },
    attach: { audio: attach('audio'), video: attach('video') },
    control: (kind: PlayerKind) => seats[kind].control,
    // Something else paused it, such as another program that took the sound.
    paused: (kind: PlayerKind) => void (seats[kind].isWanted = false),
    choose,
    leave,
  }
}
