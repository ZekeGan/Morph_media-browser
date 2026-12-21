// Website source health check & live matrix (R-301, R-679): asks every metadata source for one known work (and
// optionally tests name search + cache hit repeat) and prints a concise table of latency, status, and rate-limit hits.
// Run by hand or before a release; it is not part of commit checks because it uses the live network.
//   pnpm check:sources                  every preview source
//   pnpm check:sources --search         every public search source (+ repeat cache-hit check)
//   pnpm check:sources --matrix         both preview and search matrices
//   pnpm check:sources --query "Zelda"  override search query
//   pnpm check:sources hitomi steam     only these sources
//   pnpm check:sources hitomi=<url>     another work for a source
import {
  type MetadataSourceId,
  metadataSources,
  searchableSources,
  type SearchSourceId,
} from '../src/shared/sources'

import { metadata, searchSources, SourceError } from '../tests/support/rust-core'

// One public, long-lived work per source (ExHentai galleries are read through the same public API as E-Hentai).
// Sources that need the user's own key (R-285–R-290) are listed as skipped: this check runs without keys.
const keyed = new Set<MetadataSourceId>(['tmdb', 'steamgriddb'])
const samples: Record<Exclude<MetadataSourceId, 'tmdb' | 'steamgriddb'>, string> = {
  eh: 'https://e-hentai.org/g/618395/0439fa3666/',
  exh: 'https://exhentai.org/g/618395/0439fa3666/',
  hitomi: 'https://hitomi.la/reader/1867432.html',
  bangumi: 'https://bgm.tv/subject/253',
  anilist: 'https://anilist.co/anime/1/',
  dlsite: 'https://www.dlsite.com/maniax/work/=/product_id/RJ01017217.html',
  steam: 'https://store.steampowered.com/app/620/',
  vndb: 'https://vndb.org/v17',
  musicbrainz: 'https://musicbrainz.org/release/b84ee12a-09ef-421b-82de-0441a926375b',
  openlibrary: 'https://openlibrary.org/works/OL45804W',
  pixiv: 'https://www.pixiv.net/artworks/20',
  commons: 'https://commons.wikimedia.org/wiki/File:Example.jpg',
  mangadex: 'https://mangadex.org/title/801513ba-a712-498c-8f57-cae55b38cc92',
  kitsu: 'https://kitsu.app/anime/cowboy-bebop',
  mangaupdates: 'https://www.mangaupdates.com/series/njeqwry/berserk',
  narou: 'https://ncode.syosetu.com/n9669bk/',
  itunes: 'https://music.apple.com/jp/album/discovery/697194953',
  deezer: 'https://www.deezer.com/album/302127',
  danbooru: 'https://danbooru.donmai.us/posts/1',
  googlebooks: 'https://books.google.com/books?id=zyTCAlFPjgYC',
  booth: 'https://booth.pm/ja/items/8011749',
  kakuyomu: 'https://kakuyomu.jp/works/2912051603596422650',
  nhentai: 'https://nhentai.net/g/1/',
  itch: 'https://maddymakesgamesinc.itch.io/celesteclassic',
  wikidata: 'https://www.wikidata.org/wiki/Q42',
  web: 'https://www.example.com/',
}
const rawArgs = process.argv.slice(2)
let runPreview = true
let runSearch = false
let query = 'Portal 2'
const args: string[] = []
for (let i = 0; i < rawArgs.length; i++) {
  const arg = rawArgs[i]
  if (arg === '--search') {
    runSearch = true
    runPreview = false
  } else if (arg === '--matrix') {
    runSearch = true
    runPreview = true
  } else if (arg === '--query' && rawArgs[i + 1]) {
    query = rawArgs[++i]
  } else {
    args.push(arg)
  }
}
const overrides = new Map(
  args
    .filter((arg) => arg.includes('='))
    .map((arg) => arg.split(/=(.*)/s).slice(0, 2) as [string, string])
)
const picked = args.map((arg) => arg.split('=')[0])
const ids = metadataSources
  .map((source) => source.id)
  .filter((id) => !picked.length || picked.includes(id))

let failed = 0
if (runPreview) {
  console.log('=== Preview Matrix ===')
  for (const id of ids) {
    const name = metadataSources.find((source) => source.id === id)!.name
    if (keyed.has(id) && !overrides.has(id)) {
      console.log(`${name.padEnd(18)} SKIP    needs your own key; not checked`)
      continue
    }
    const url = overrides.get(id) ?? samples[id as keyof typeof samples]
    const started = Date.now()
    let line: string
    try {
      const result = await metadata(url, id)
      const firstMs = Date.now() - started
      const repeatStart = Date.now()
      await metadata(url, id)
      const cacheMs = Date.now() - repeatStart
      const cover = result.cover ? 'cover' : 'no cover'
      line = `OK      ${result.preview.values.length} fields, ${cover} — ${result.preview.title.slice(0, 42)}  (${firstMs}ms / cache ${cacheMs}ms)`
    } catch (error) {
      failed++
      const kind = error instanceof SourceError ? error.kind : 'other'
      const wait =
        error instanceof SourceError && error.retryAfterSec ? ` ~${error.retryAfterSec}s` : ''
      line = `FAIL    ${kind}${wait}: ${error instanceof Error ? error.message : String(error)}  (${Date.now() - started}ms)`
    }
    console.log(`${name.padEnd(18)} ${line}`)
    console.log(`${''.padEnd(18)} ${url}`)
  }
}
if (runSearch) {
  console.log(`\n=== Search Matrix (query="${query}") ===`)
  const searchIds = searchableSources.filter(
    (id) => !keyed.has(id) && (!picked.length || picked.includes(id))
  ) as SearchSourceId[]
  for (const id of searchIds) {
    const name = metadataSources.find((source) => source.id === id)!.name
    const started = Date.now()
    try {
      const res = await searchSources(query, ['zh-TW', 'ja', 'en'], { sources: [id] })
      const firstMs = Date.now() - started
      if (res.failedSources.includes(id)) {
        failed++
        console.log(
          `${name.padEnd(18)} FAIL    ${res.failedReasons[id] ?? 'unknown'}  (${firstMs}ms)`
        )
      } else {
        const repeatStart = Date.now()
        await searchSources(query, ['zh-TW', 'ja', 'en'], { sources: [id] })
        const cacheMs = Date.now() - repeatStart
        console.log(
          `${name.padEnd(18)} OK      ${String(res.candidates.length).padStart(2)} results  (${firstMs}ms / cache ${cacheMs}ms)`
        )
      }
    } catch (error) {
      failed++
      console.log(
        `${name.padEnd(18)} FAIL    ${error instanceof Error ? error.message : String(error)}  (${Date.now() - started}ms)`
      )
    }
  }
}
console.log(
  failed
    ? `\n${failed} check(s) need a look. Error kinds: offline = can't connect, busy = rate-limited, notFound = sample gone, restricted = needs access, format = reply changed.`
    : '\nAll checked sources answered cleanly.'
)
process.exit(failed ? 1 : 0)
