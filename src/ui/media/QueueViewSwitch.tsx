import { Segments } from '../common/Segments'
import { t as tr } from '../i18n'

export type QueueView = 'list' | 'images'

// The list or picture view of every media queue.
export function QueueViewSwitch({
  view,
  change,
}: {
  view: QueueView
  change: (view: QueueView) => void
}) {
  return (
    <Segments
      label={tr('影片佇列展示')}
      show="icon"
      value={view}
      onChange={change}
      options={[
        { value: 'list', label: tr('清單模式'), icon: 'list' },
        { value: 'images', label: tr('圖片模式'), icon: 'image' },
      ]}
      tipZIndex="var(--layer-viewer-menu)"
    />
  )
}
