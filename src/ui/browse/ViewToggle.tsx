import { Icon } from '../common/icons'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr } from '../i18n'

export type QueueView = 'list' | 'images'

// The list/image presentation switch shared by every media queue.
export function ViewToggle({
  view,
  change,
}: {
  view: QueueView
  change: (view: QueueView) => void
}) {
  return (
    <div role="group" aria-label={tr('影片佇列展示')}>
      {(['list', 'images'] as const).map((mode) => (
        <TipIconButton
          label={tr(mode === 'list' ? '清單模式' : '圖片模式')}
          tooltipProps={{ key: mode, zIndex: 'var(--layer-viewer-menu)' }}
          variant={view === mode ? 'light' : 'subtle'}
          aria-pressed={view === mode}
          onClick={() => change(mode)}
        >
          <Icon name={mode === 'list' ? 'list' : 'image'} />
        </TipIconButton>
      ))}
    </div>
  )
}
