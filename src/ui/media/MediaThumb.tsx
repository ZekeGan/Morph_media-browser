import { useEffect, useRef, useState } from 'react'

import type { MediaEntry } from '../../shared/explorer'
import { audioCoverUrl } from '../../shared/mediaUrl'

import { Icon, type IconName } from '../common/icons'
import { fadeInPicture } from '../common/thumbMotion'

// Embedded audio covers are read once per file and kept for the session; a file without one is remembered too.
const covers = new Map<string, Promise<string | undefined>>()
const limit = 80

export function audioCover(url: string) {
  let cover = covers.get(url)
  if (!cover) {
    cover = fetch(audioCoverUrl(url))
      .then(async (response) =>
        response.status === 200 ? URL.createObjectURL(await response.blob()) : undefined
      )
      .catch(() => undefined)
    covers.set(url, cover)
    if (covers.size > limit) {
      const [oldest, value] = covers.entries().next().value!
      covers.delete(oldest)
      void value.then((blob) => blob && URL.revokeObjectURL(blob))
    }
  }
  return cover
}

const kindIcon = (kind: MediaEntry['kind']): IconName =>
  kind === 'audio' ? 'music' : kind === 'image' ? 'image' : kind === 'video' ? 'video' : 'file'

// The preview square shared by the media queues: the kind icon underneath, the thumbnail (or audio cover) on top,
// and an optional active play/pause badge overlay above the image (R-674).
// Audio cover order (Order A): explicit folder cover -> embedded audio cover -> shared folder auto-cover -> icon.
export function MediaThumb({
  entry,
  icon,
  size = 24,
  priorityCover,
  fallbackCover,
}: {
  entry: MediaEntry
  icon?: IconName
  size?: number
  priorityCover?: string
  fallbackCover?: string
}) {
  const box = useRef<HTMLSpanElement>(null)
  const still = entry.thumb && entry.mime !== 'image/gif' ? entry.thumb : undefined
  const [embedded, setEmbedded] = useState<string>()
  const [embeddedChecked, setEmbeddedChecked] = useState(false)
  const [failedSrcs, setFailedSrcs] = useState<string[]>([])
  useEffect(() => {
    setEmbedded(undefined)
    setEmbeddedChecked(false)
    setFailedSrcs([])
    const node = box.current
    if (entry.kind !== 'audio' || !node) return
    let active = true
    const observer = new IntersectionObserver((seen) => {
      if (!seen.some((item) => item.isIntersecting)) return
      observer.disconnect()
      void audioCover(entry.url).then((url) => {
        if (!active) return
        setEmbedded(url)
        setEmbeddedChecked(true)
      })
    })
    observer.observe(node)
    return () => {
      active = false
      observer.disconnect()
    }
  }, [entry.kind, entry.url, priorityCover, fallbackCover])
  const candidates =
    entry.kind === 'audio'
      ? [priorityCover, embedded, embeddedChecked ? fallbackCover : undefined]
      : [still]
  const src = candidates.find(
    (candidate): candidate is string => !!candidate && !failedSrcs.includes(candidate)
  )
  return (
    <span ref={box} className="media-thumb">
      <Icon name={kindIcon(entry.kind)} size={size} />
      {src && (
        <img
          key={src}
          src={src}
          alt=""
          loading="lazy"
          onLoad={(event) => fadeInPicture(event.currentTarget, src)}
          onError={() => setFailedSrcs((list) => (list.includes(src) ? list : [...list, src]))}
        />
      )}
      {icon && (
        <span className="media-thumb-badge" aria-hidden="true">
          <Icon name={icon} size={15} filled />
        </span>
      )}
    </span>
  )
}
