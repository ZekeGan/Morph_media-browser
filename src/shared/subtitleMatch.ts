// R-723: which subtitle file beside a video belongs to it, by name only: the video's own name, alone or followed by
// languages and flags ("Movie.zh-TW.forced.srt"). Anything else after the name (an episode number, a group's name)
// means another video or a guess, and a wrong subtitle is worse than none.

// Languages are told apart as ISO 639-1 codes, Chinese also by its writing (zh-Hant, zh-Hans).
const written: Record<string, string[]> = {
  cht: ['zh-Hant'],
  tc: ['zh-Hant'],
  hant: ['zh-Hant'],
  tw: ['zh-Hant'],
  hk: ['zh-Hant'],
  big5: ['zh-Hant'],
  chs: ['zh-Hans'],
  sc: ['zh-Hans'],
  hans: ['zh-Hans'],
  cn: ['zh-Hans'],
  gb: ['zh-Hans'],
  jptc: ['ja', 'zh-Hant'],
  tcjp: ['ja', 'zh-Hant'],
  jpsc: ['ja', 'zh-Hans'],
  scjp: ['ja', 'zh-Hans'],
  chi: ['zh'],
  zho: ['zh'],
  chinese: ['zh'],
  jp: ['ja'],
  jpn: ['ja'],
  japanese: ['ja'],
  eng: ['en'],
  english: ['en'],
  kor: ['ko'],
  korean: ['ko'],
  spa: ['es'],
  spanish: ['es'],
  fre: ['fr'],
  fra: ['fr'],
  french: ['fr'],
  ger: ['de'],
  deu: ['de'],
  german: ['de'],
}
const partial = new Set(['forced', 'signs'])
const flags = new Set([...partial, 'default', 'full', 'sdh', 'cc', 'hi', 'sub', 'subs'])
// "繁中", "简体&英文", "日本語": languages written in their own characters.
const characters: [RegExp, string][] = [
  [/[繁正]/, 'zh-Hant'],
  [/[简簡]/, 'zh-Hans'],
  [/日/, 'ja'],
  [/英/, 'en'],
  [/[韩韓]/, 'ko'],
]
const onlyLanguages = /^[繁正简簡體体中日本英韩韓國国文語语字幕双雙]+$/

const names = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' })
const isLanguage = (code: string) => {
  try {
    return !!names.of(code)
  } catch {
    return false
  }
}

const parts = (text: string) =>
  text
    .normalize('NFC')
    .toLowerCase()
    .split(/[\s.\-_&+,()[\]]+/)
    .filter(Boolean)

interface Suffix {
  languages: string[]
  forced: boolean
}

// What stands after the video's name, or nothing when some of it is neither a language nor a flag.
function readSuffix(text: string): Suffix | undefined {
  const languages: string[] = []
  let forced = false
  let region = false
  for (const part of parts(text)) {
    // "en-GB" is a country, "gb" alone the Simplified Chinese encoding.
    const country = part === 'gb' && languages.at(-1) === 'en'
    const known = !country && Object.hasOwn(written, part) ? written[part] : undefined
    if (known) {
      // "zh-TW" is one language: the writing says more than the "zh" before it.
      if (known[0].startsWith('zh-') && languages.at(-1) === 'zh') languages.pop()
      languages.push(...known)
      region = false
    } else if (flags.has(part)) {
      forced ||= partial.has(part)
      region = false
    } else if (region && /^[a-z]{2}$/.test(part)) {
      region = false
    } else if (/^[a-z]{2,3}$/.test(part) && isLanguage(part)) {
      languages.push(part)
      region = true
    } else if (onlyLanguages.test(part)) {
      const found = characters.filter(([written]) => written.test(part)).map(([, code]) => code)
      languages.push(...(found.length ? found : ['zh']))
      region = false
    } else return undefined
  }
  return { languages, forced }
}

/** The languages a tag or a list of words names ("zh-TW", "chi", "繁日"); none when it says something else. */
export const subtitleLanguages = (text: string | undefined): string[] =>
  (text && readSuffix(text)?.languages) || []

const stem = (name: string) => name.replace(/\.[^.]*$/, '').normalize('NFC')

function suffixOf(video: string, subtitle: string): Suffix | undefined {
  const wanted = stem(video).toLowerCase()
  const name = stem(subtitle)
  if (!name.toLowerCase().startsWith(wanted)) return undefined
  const rest = name.slice(wanted.length)
  if (!rest) return { languages: [], forced: false }
  return /^[\s.\-_&+,([]/.test(rest) ? readSuffix(rest) : undefined
}

/** The language a subtitle file's name gives for this video, to be remembered when it is picked by hand. */
export const subtitleFileLanguage = (video: string, subtitle: string) =>
  suffixOf(video, subtitle)?.languages[0]

// 3: the same language and writing; 2: Chinese that does not say which writing; 1: the other writing.
function closeness(languages: string[], wanted: string) {
  if (languages.includes(wanted)) return 3
  if (!wanted.startsWith('zh')) return 0
  if (languages.includes('zh')) return 2
  return languages.some((language) => language.startsWith('zh')) ? 1 : 0
}

/** The subtitle files of this video, the best first: `wanted` lists the languages to prefer, the first one most. */
export function matchingSubtitles<T extends { name: string }>(
  video: string,
  subtitles: T[],
  wanted: string[]
): T[] {
  const rank = ({ languages, forced }: Suffix) => [
    // A forced subtitle has only the lines in a foreign language: the last to be taken.
    forced ? 0 : 1,
    ...wanted.map((language) => closeness(languages, language)),
    languages.length ? 0 : 1,
  ]
  return subtitles
    .flatMap((file) => {
      const suffix = suffixOf(video, file.name)
      return suffix ? [{ file, rank: rank(suffix) }] : []
    })
    .sort((a, b) => {
      const at = a.rank.findIndex((value, index) => value !== b.rank[index])
      return at < 0 ? 0 : b.rank[at] - a.rank[at]
    })
    .map(({ file }) => file)
}
