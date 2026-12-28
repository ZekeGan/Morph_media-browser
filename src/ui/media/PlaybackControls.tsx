// The one set of playback controls (R-748, R-750): the large player, the mini window and the bar all draw this, so
// their order, icons and states cannot drift apart. It only shows and reports; what plays is decided by its owner.
import { Icon } from '../common/icons'
import { useChangedKeys, withKey } from '../common/shortcuts'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr } from '../i18n'
import { PlayOrderButton } from './playOrder'
import { SwapIcon } from './SwapIcon'

// Above the player, which covers the app.
const tip = { zIndex: 'var(--layer-viewer-menu)' }

export interface ShuffleSwitch {
  isOn: boolean
  isDisabled: boolean
  change: () => void
}

interface PlaybackControlsProps {
  // 44px play button for the large player; 28px everywhere else.
  isLarge?: boolean
  isVideo?: boolean
  isPaused: boolean
  toggle: () => void
  previous?: () => void
  next?: () => void
  // Left out where there is no queue to mix; the others keep their places.
  shuffle?: ShuffleSwitch
}

export function ShuffleButton({
  shuffle,
  size = 'md',
  iconSize = 16,
}: {
  shuffle: ShuffleSwitch
  size?: string | number
  iconSize?: number
}) {
  return (
    <TipIconButton
      label={shuffle.isOn ? tr('隨機順序：按一下恢復原本的順序') : tr('隨機順序：打亂還沒播的')}
      tooltipProps={tip}
      keepOnPress
      className="playback-switch"
      size={size}
      variant="subtle"
      aria-label={tr('隨機順序')}
      aria-pressed={shuffle.isOn}
      disabled={shuffle.isDisabled}
      onClick={shuffle.change}
    >
      <Icon name="shuffle" size={iconSize} />
    </TipIconButton>
  )
}

export function PlaybackControls({
  isLarge = false,
  isVideo = false,
  isPaused,
  toggle,
  previous,
  next,
  shuffle,
}: PlaybackControlsProps) {
  useChangedKeys()
  const size = isLarge ? 36 : 'md'
  const iconSize = isLarge ? 20 : 16
  const previousName = isVideo ? tr('上一部') : tr('上一首')
  const nextName = isVideo ? tr('下一部') : tr('下一首')
  const playName = isPaused ? tr('播放') : tr('暫停')
  return (
    <div className="playback-controls" data-large={isLarge || undefined}>
      <div>
        {shuffle && <ShuffleButton shuffle={shuffle} size={size} iconSize={iconSize} />}
        <TipIconButton
          label={withKey(previousName, 'play.previous')}
          tooltipProps={tip}
          size={size}
          variant="subtle"
          aria-label={previousName}
          disabled={!previous}
          onClick={previous}
        >
          <Icon name="previous" size={iconSize} />
        </TipIconButton>
      </div>
      <TipIconButton
        label={withKey(playName, 'play.toggle')}
        tooltipProps={tip}
        className="playback-play"
        size={isLarge ? 44 : 'md'}
        variant="filled"
        aria-label={playName}
        onClick={toggle}
      >
        <SwapIcon isOn={isPaused} on="play" off="pause" size={iconSize} />
      </TipIconButton>
      <div>
        <TipIconButton
          label={withKey(nextName, 'play.next')}
          tooltipProps={tip}
          size={size}
          variant="subtle"
          aria-label={nextName}
          disabled={!next}
          onClick={next}
        >
          <Icon name="next" size={iconSize} />
        </TipIconButton>
        <PlayOrderButton size={size} iconSize={iconSize} />
      </div>
    </div>
  )
}
