import { Icon, type IconName } from '../common/icons'

// R-796: an icon with two states, such as play and pause; the one fades out while the other fades in.
export function SwapIcon({
  isOn,
  on,
  off,
  size,
}: {
  isOn: boolean
  on: IconName
  off: IconName
  size: number
}) {
  return (
    <span className="swap-icon">
      <Icon name={on} size={size} className={isOn ? '' : 'is-away'} />
      <Icon name={off} size={size} className={isOn ? 'is-away' : ''} />
    </span>
  )
}
