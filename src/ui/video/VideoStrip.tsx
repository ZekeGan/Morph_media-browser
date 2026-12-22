import type { RefObject } from 'react'

import type { MediaEntry } from '../../shared/explorer'

import { Icon } from '../common/icons'
import { t as tr } from '../i18n'

// The folder's other videos under the picture.
export function VideoStrip({
  hideStrip,
  strip,
  videos,
  file,
  selectVideo,
}: {
  hideStrip: boolean
  strip: RefObject<HTMLDivElement | null>
  videos: MediaEntry[]
  file: MediaEntry
  selectVideo: (entry: MediaEntry) => void
}) {
  return (
    <>
      {!hideStrip && (
        <div ref={strip} className="video-strip" aria-label={tr('資料夾影片')}>
          {videos.map((entry) => (
            <button
              key={entry.id}
              className={'video-tile ' + (entry.id === file.id ? 'active' : '')}
              aria-label={tr('播放 ') + entry.name}
              title={entry.name}
              onClick={() => selectVideo(entry)}
            >
              {entry.thumb ? (
                <img
                  src={entry.thumb}
                  alt=""
                  onError={(event) => {
                    event.currentTarget.style.display = 'none'
                  }}
                />
              ) : (
                <span className="video-symbol">
                  <Icon name="play" size={24} />
                </span>
              )}
              <span>{entry.name}</span>
            </button>
          ))}
        </div>
      )}
    </>
  )
}
