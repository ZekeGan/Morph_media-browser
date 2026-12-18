// Website sources (R-643). The requests, the websites' own rules and the reading of their replies are Rust
// (rust/core/src/sources); here the address is matched to a website, the user's key for it is fetched, and a failure
// gets its sentence.
import type { MetadataCandidate, MetadataPreview } from '../shared/explorer'
import { KEY_MAYBE_NSFW, KEY_MISSING, KEY_REJECTED, keySite } from '../shared/keys'
import { type MetadataSourceId, sourceForUrl } from '../shared/sources'

import { version } from '../../package.json'
import { coreOperation } from './core'

// Sent with every request so sites can tell who is asking (and a contact address per MusicBrainz policy, R-570). The
// product token cannot contain a colon, so the name is written without it there.
const agent = `Morph/${version} (https://github.com/ZekeGan/Morph_media-browser)`

// Why a website source failed (R-300, R-461): "busy" is a site refusing too many requests, "slow" a reply that did not
// come in time. Each kind is one fixed sentence so the window can translate it by lookup.
export type SourceErrorKind = 'offline' | 'busy' | 'slow' | 'notFound' | 'restricted' | 'format'

const sourceErrorText: Record<SourceErrorKind, string> = {
  offline: '無法連線到來源網站；網站可能暫時無法使用或已更換網址',
  busy: '來源網站暫時拒絕過多的請求；請稍等一下再試',
  slow: '來源網站回應太慢，已逾時；請稍後再試',
  notFound: '來源找不到這個作品；請確認網址或 ID 是否正確',
  restricted: '來源需要金鑰、登入或成人內容權限才能取得這個作品',
  format: '來源資料格式已變更，無法解析；未執行遠端程式',
}
const keyErrorText: Record<string, string> = {
  keyMissing: KEY_MISSING,
  keyRejected: KEY_REJECTED,
  keyMaybeNsfw: KEY_MAYBE_NSFW,
}

export class SourceError extends Error {
  constructor(readonly kind: SourceErrorKind) {
    super(sourceErrorText[kind])
  }
}

async function ask<T>(op: string, args: object): Promise<T> {
  try {
    return await coreOperation<T>(op, { ...args, agent })
  } catch (error) {
    const kind = /^source:(\w+)$/.exec((error as Error).message)?.[1]
    if (kind && Object.hasOwn(sourceErrorText, kind)) throw new SourceError(kind as SourceErrorKind)
    if (kind && Object.hasOwn(keyErrorText, kind)) throw new Error(keyErrorText[kind])
    throw error
  }
}

export interface Picture {
  bytes: Buffer
  mime: string
  ext: string
}

// R-422: a picture of the source's own list; n is its number among the screenshots (1-based). Older records may hold
// SteamGridDB's hero, logo and icon (R-511).
export interface SourceImage extends Picture {
  role: 'screenshot' | 'hero' | 'logo' | 'icon'
  n?: number
}

type Named = { mime: string; ext: string; size: number }
type Answer = {
  value: {
    token?: string
    preview: Omit<MetadataPreview, 'token'>
    cover?: Named
    albumCover?: Named
    images?: (Named & Pick<SourceImage, 'role' | 'n'>)[]
  }
  bytes: Buffer
}

type KeyFor = (site: string) => Promise<Record<string, string> | undefined>

const dataUrl = (picture: Picture) =>
  `data:${picture.mime};base64,${picture.bytes.toString('base64')}`

// The preview of one work page. `expected`: the source the user chose; another one's address is refused.
export async function metadata(
  address: string,
  expected?: MetadataSourceId,
  options: {
    keyFor?: KeyFor
    // R-381: the languages to take titles and descriptions in, first choice first.
    languages?: string[]
    // R-449: the MusicBrainz album version to merge in (null: the album alone), and the folder's music file count to
    // pick one by.
    release?: string | null
    trackCount?: number
    // R-646: Rust keeps the preview under a token for the import that may follow.
    hold?: boolean
  } = {}
) {
  if (typeof address !== 'string' || address.length > 2048) throw new Error('來源網址不合法')
  const source = address.trim()
  const provider = sourceForUrl(source)
  if (!provider || (expected && provider !== expected)) {
    throw new Error('來源網址與選定來源不符或未支援')
  }
  const { value, bytes } = await ask<Answer>(options.hold ? 'sourceHold' : 'sourcePreview', {
    source,
    provider,
    keys: (keySite(provider) && (await options.keyFor?.(provider))) || {},
    languages: options.languages ?? [],
    release: options.release,
    trackCount: options.trackCount,
  })
  // The pictures follow one another in this order.
  let at = 0
  const take = ({ size, ...named }: Named) => ({
    ...named,
    bytes: Buffer.from(bytes.subarray(at, (at += size))),
  })
  const { preview } = value
  const cover = value.cover && take(value.cover)
  const albumCover = value.albumCover && take(value.albumCover)
  const images = value.images?.map(take) as SourceImage[] | undefined
  if (cover) preview.image = dataUrl(cover)
  if (albumCover) preview.albumImage = dataUrl(albumCover)
  return { preview, cover, albumCover, images, token: value.token }
}

// R-418: candidates for a folder's name. `sources`: ask only these (a key-less TMDB or FANZA is still skipped).
export async function searchSources(
  query: unknown,
  languages: string[] = [],
  options: { keyFor?: KeyFor; sources?: readonly MetadataSourceId[] } = {}
): Promise<{
  candidates: MetadataCandidate[]
  failedSources: MetadataSourceId[]
  failedReasons: Partial<Record<MetadataSourceId, SourceErrorKind>>
}> {
  const keys: Record<string, Record<string, string>> = {}
  for (const site of ['tmdb', 'fanza', 'bangumi']) {
    // A key that cannot be read leaves its source out; the others still answer.
    keys[site] = (await options.keyFor?.(site).catch(() => undefined)) ?? {}
  }
  return ask('sourceSearch', { query, languages, sources: options.sources, keys })
}

export interface RemoteImage extends Picture {
  name: string
}

// Downloads a picture from an address the user typed: public hosts only, and the bytes must be a picture. `hold`: Rust
// keeps it under a token for the import that may follow (R-646).
export async function fetchImageUrl(
  url: string,
  hold = false
): Promise<RemoteImage & { token?: string }> {
  const { value, bytes } = await ask<{
    value: Omit<RemoteImage, 'bytes'> & { token?: string }
    bytes: Buffer
  }>(hold ? 'pictureHold' : 'webPicture', { url })
  return { ...value, bytes }
}
