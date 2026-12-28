import type { MediaEntry } from '../../shared/explorer'
import type { FolderRow } from '../../shared/model'

import { t as tr } from '../i18n'
import { podcastFolder } from './podcast'
import { clockText, placeProgress, videoPlace, watchState } from './videoPlace'

type Source = Pick<FolderRow, 'rowId' | 'record'>

const placeOf = (row: Source, file: MediaEntry) =>
  file.kind === 'video' ? videoPlace(podcastFolder(row), file.id) : undefined

// R-747: how far a video in a list was watched, for the line under its name; nothing for one not started.
export function videoPlaceText(row: Source, file: MediaEntry) {
  const place = placeOf(row, file)
  const state = watchState(place)
  if (!place || state === 'new') return undefined
  return state === 'done' ? tr('已看完') : tr('看到 {0}', clockText(place.time))
}

// On the thumbnail of a video: its length, and a thin line for the part watched. Only a video that was opened before
// has a known length; the files are not read for it.
export function VideoPlaceMark({ row, file }: { row: Source; file: MediaEntry }) {
  const place = placeOf(row, file)
  const progress = placeProgress(place)
  if (!place) return null
  return (
    <span className="video-place" aria-hidden="true">
      <small>{clockText(place.duration)}</small>
      {progress !== undefined && <i style={{ width: Math.round(progress * 100) + '%' }} />}
    </span>
  )
}
