// Websites for unit tests: the Rust core asks here instead of the network (src-tauri/core/src/sources/net.rs). A test gives
// a function like fetch; nothing here ever reaches a website, and a request nobody answers fails as "offline".
import type { MetadataSourceId } from '../../src/shared/sources'

import { coreWithoutWindow, setCoreOperation } from './core'
import * as sources from './rust-core'

type Net = {
  id: string
  lookup?: string
  url: string
  method: string
  headers: Record<string, string>
  body?: string
  redirect: 'manual' | 'error'
}

const offline = (async () => {
  throw new TypeError('fetch failed')
}) as typeof fetch
const anywhere = async (_host: string) => ['93.184.216.34']

let fetcher: typeof fetch = offline
let lookup = anywhere
// An assertion that failed while a website answered: it fails the test instead of reading as "offline".
let failed: Error | undefined

const operation = coreWithoutWindow((message) => {
  if (message.net) void reply(message.net as Net)
})
setCoreOperation(operation)

async function reply(net: Net) {
  const answer = async () => {
    if (net.lookup !== undefined) return { addresses: await lookup(net.lookup) }
    const { url, body, ...init } = net
    const response = await fetcher(url, { ...init, ...(body ? { body } : {}) })
    const redirect = [301, 302, 303, 307, 308].includes(response.status)
    if (redirect && net.redirect === 'error') throw new TypeError('redirect')
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()).toString('base64'),
    }
  }
  const result = await answer().catch((error: Error) => {
    if (error.name === 'AssertionError') failed ??= error
    return { error: error.name === 'TimeoutError' ? 'slow' : 'offline' }
  })
  await operation('netReply', { id: net.id, ...result })
}

// The waits are short, so that a test of a busy website does not take seconds: busy and dropped are the pauses before
// asking again, pace the gap between MusicBrainz requests (all in milliseconds).
let ready: Promise<unknown> | undefined
const waits = { busy: 20, busyMost: 60, dropped: 10, pace: 1 }
let currentWaits = { ...waits }

export const setWaits = (changed: Partial<typeof waits> = {}) => {
  currentWaits = { ...waits, ...changed }
  return (ready = operation('netFake', currentWaits))
}

export function setNetwork(answer: typeof fetch = offline, resolve: typeof lookup = anywhere) {
  const switched = answer !== fetcher
  fetcher = answer
  lookup = resolve
  if (switched || !ready) {
    ready = operation('netFake', currentWaits)
  }
  return ready
}

async function checked<T>(work: Promise<T>): Promise<T> {
  return work.finally(() => {
    const error = failed
    failed = undefined
    if (error) throw error
  })
}

export async function metadata(
  address: string,
  answer: typeof fetch,
  expected?: MetadataSourceId,
  options: Parameters<typeof sources.metadata>[2] & { lookup?: typeof lookup } = {}
) {
  await setNetwork(answer, options.lookup)
  return checked(sources.metadata(address, expected, options))
}

export async function searchSources(
  query: unknown,
  answer: typeof fetch,
  languages?: string[],
  options?: Parameters<typeof sources.searchSources>[2]
) {
  await setNetwork(answer)
  return checked(sources.searchSources(query, languages, options))
}

export async function fetchImageUrl(
  url: string,
  options: { fetcher?: typeof fetch; lookup?: typeof lookup } = {}
) {
  await setNetwork(options.fetcher, options.lookup)
  return checked(sources.fetchImageUrl(url))
}
