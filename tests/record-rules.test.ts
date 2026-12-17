// R-645: the rules of the portable records are written twice: for the window (src/shared) and for what reads and writes the
// files (rust/core/src/records). Here both are asked about the same records, good ones, older ones and thousands that were
// changed at random, and must give the same record back or refuse it with the same sentence.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { dateOrText, readDate, validFieldValue } from '../src/shared/fields'
import { projectImageCells } from '../src/shared/layouts'
import {
  type Project,
  validateFolder,
  validateProject,
  withoutGroupCells,
} from '../src/shared/model'
import {
  checkManifest,
  exportPathRole,
  migrateRecord,
  normalizeExportPath,
} from '../src/shared/project-export'
import { stabilizeQuery } from '../src/shared/query'
import { textAsDate, unifyTarget } from '../src/shared/unifyDates'
import { upgradeStored } from '../src/shared/upgrade'

import { coreOperation } from '../src/backend/core'
import { withoutField } from '../src/backend/maintenance'
import { randomOf } from './support/damage'

// More of them when the rules change: RECORD_COPIES=200000.
const COPIES = Number(process.env.RECORD_COPIES ?? 4000)
const SEED = Number(process.env.RECORD_SEED ?? 1)

type Json = Record<string, any>

const json = (name: string) =>
  JSON.parse(readFileSync(`tests/fixtures/${name}.json`, 'utf8')) as Json
const { folder, project } = json('records') as { folder: Json; project: Json }

type Answer = { text?: string; error?: string }

async function rust(rule: string, value: unknown, field = '', fields?: unknown): Promise<Answer> {
  try {
    const args = { do: rule, value: JSON.stringify(value), field, fields }
    return { text: await coreOperation<string>('recordRules', args) }
  } catch (error) {
    return { error: (error as Error).message }
  }
}

function window(rule: () => unknown): Answer {
  try {
    return { text: JSON.stringify(rule()) ?? 'null' }
  } catch (error) {
    // The window's rules trip over a list where they expect a record; that refuses it too, without a sentence.
    return { error: error instanceof TypeError ? undefined : (error as Error).message }
  }
}

const differ = (a: Answer, b: Answer) =>
  a.text !== b.text || (a.error !== b.error && !('error' in a && a.error === undefined))

async function same(
  rule: string,
  value: unknown,
  inWindow: () => unknown,
  field = '',
  more?: unknown
) {
  const expected = window(inWindow)
  const answer = await rust(rule, value, field, more)
  if (differ(expected, answer)) {
    const [now, before] = [answer, expected].map((one) => one.text ?? String(one.error))
    const at = [...now].findIndex((letter, n) => letter !== before[n])
    const part = (text: string) => text.slice(Math.max(0, at - 200), at + 200)
    assert.fail(
      `${rule} ${field}\nRust:   ${part(now)}\nwindow: ${part(before)}\nof ${JSON.stringify(value).slice(0, 6000)}`
    )
  }
  return answer
}

const read = (value: unknown) => () => {
  const record = upgradeStored(structuredClone(value))
  if ((value as Json)?.kind === 'media-viewer.project') validateProject(record)
  else validateFolder(record)
  return record
}

const good = [
  folder,
  project,
  json('folder-v1'),
  json('project-v1'),
  json('project-v2'),
  json('project-v3'),
]

test('R-645: good records, older ones included, are read the same', async () => {
  for (const record of good) {
    const answer = await same('read', record, read(record))
    assert.equal(answer.error, undefined, JSON.stringify(record).slice(0, 200))
  }
  for (const version of [5, 99, 4.5, '4', null]) {
    const newer = { ...project, schemaVersion: version }
    await same('read', newer, read(newer))
    const details = { ...folder, details: { ...folder.details, schemaVersion: version } }
    await same('read', details, read(details))
  }
})

test('R-645: an old component without a size in numbers is never lost: the project is refused and stays', async () => {
  const v3 = json('project-v3')
  const cell = (kind: string, grid: object) => ({
    cellId: 'old',
    kind,
    grid,
    style: project.cells[2].style,
  })
  for (const height of [undefined, null, [], [2], '2', '0x2', 'Infinity', {}]) {
    for (const kind of ['album-facts', 'book-card', 'album-info']) {
      const grid = { x: 0, y: 0, w: 4, h: height }
      const old = { ...v3, schemaVersion: kind === 'album-info' ? 2 : 3, cells: [cell(kind, grid)] }
      const answer = await same('read', old, read(old))
      assert.ok(answer.error, kind + ' ' + JSON.stringify(height))
    }
  }
})

test('R-645: very large projects are read in little time', async () => {
  const fields = Array.from({ length: 4000 }, (_, n) => ({
    attributeId: 'f' + n,
    alias: 'F' + n,
    type: 'string',
  }))
  const groups = Array.from({ length: 100 }, (_, n) => ({
    groupId: 'g' + n,
    name: 'G' + n,
    memberIds: fields.slice(n * 20, n * 20 + 20).map((field) => field.attributeId),
  }))
  const layouts = Array.from({ length: 30 }, (_, n) => ({ id: 'l' + n, name: 'L' + n, cells: [] }))
  const { groupSources: _sources, ...plain } = project
  const large = {
    ...plain,
    fieldBindings: fields,
    fieldGroups: groups,
    cells: [],
    layoutPresets: layouts,
    activeLayoutId: 'l0',
    panelPresets: [{ id: 'p', name: 'P', cells: [] }],
    panelPresetId: 'p',
    savedSearches: [],
  }
  const named = {
    ...large,
    fieldGroups: fields.map(({ attributeId }) => ({
      groupId: attributeId,
      name: 'Same',
      memberIds: [attributeId],
    })),
  }
  const twins = {
    ...large,
    schemaVersion: 2,
    cells: Array.from({ length: 8000 }, () => ({
      cellId: 'a',
      kind: 'album-info',
      grid: { x: 0, y: 0, w: 4, h: 1 },
    })),
  }
  const started = performance.now()
  assert.equal((await rust('read', large)).error, undefined)
  assert.ok((await rust('read', named)).error)
  assert.ok((await rust('read', twins)).error)
  const seconds = (performance.now() - started) / 1000
  assert.ok(seconds < 10, `${seconds} s`)
  console.log(`large projects: ${seconds.toFixed(1)} s`)
})

// Every place in a record: the object or list, and the key in it.
function places(value: unknown, found: [Json, string][] = []): [Json, string][] {
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      found.push([value as Json, key])
      places((value as Json)[key], found)
    }
  }
  return found
}

const strange = [
  null, true, false, 0, 1, -1, 2, 3, 2.5, 12, 13, 50, 100, 101, 1e9, 1e21, 9007199254740993, '', ' ', 'x', 'X', '2',
  '..', 'a/../b', '/a', 'C:\\a', 'a\\b', '__proto__x', 'media', 'group', 'image', 'field-text', 'field-number',
  'album-facts', 'album-info', 'book-card', 'video-info', 'game-cover', 'a'.repeat(101), '😀'.repeat(60), '#12345g',
  '2020-02-30', '2020-13-01', '2026-12-18T24:00', '2026-12-18T04:05+09:00', 'http://a b', 'https://a:b@c/', [], {},
  ['title'], { attributeId: 'title', operator: 'set' }, 'İ', 'ΑΣ',
] // prettier-ignore

function spoil(record: Json, random: (below: number) => number): Json {
  const copy = structuredClone(record)
  for (let left = 1 + random(3); left > 0; left--) {
    const all = places(copy)
    const [holder, key] = all[random(all.length)]
    const [other, otherKey] = all[random(all.length)]
    const list = Array.isArray(holder)
    switch (random(6)) {
      case 0:
        if (list) holder.splice(Number(key), 1)
        else delete holder[key]
        break
      case 1:
        // A value from elsewhere in the record: an identity, a kind, a place.
        holder[key] = structuredClone(other[otherKey])
        break
      case 2:
        if (list) holder.push(structuredClone(holder[Number(key)]))
        else holder[String(strange[random(strange.length)])] = holder[key]
        break
      case 3:
        if (typeof holder[key] === 'number') holder[key] += random(5) - 2
        else if (typeof holder[key] === 'string') holder[key] += ['s', ' ', '-2', '/'][random(4)]
        break
      default:
        holder[key] = structuredClone(strange[random(strange.length)])
    }
  }
  return copy
}

// Asks about many records, some at a time.
async function many(count: number, one: (n: number) => Promise<unknown>) {
  for (let at = 0; at < count; at += 100) {
    const size = Math.min(100, count - at)
    await Promise.all(Array.from({ length: size }, (_, n) => one(at + n)))
    process.send?.({ progress: true })
  }
}

test('R-645: records changed at random are read or refused the same', async () => {
  const random = randomOf(SEED)
  let accepted = 0
  await many(COPIES, async (n) => {
    const record = spoil(good[n % good.length], random)
    const answer = await same('read', record, read(record))
    if (answer.text) accepted++
  })
  console.log(`${accepted} of ${COPIES} were still good`)
  assert.ok(accepted > COPIES / 50 && accepted < COPIES)
})

test('R-645: a removed field leaves every part of a project the same', async () => {
  const random = randomOf(SEED + 1)
  const ids = [...project.fieldBindings.map((field: Json) => field.attributeId), 'missing']
  for (const id of ids) {
    await same('withoutField', project, () => withoutField(project as Project, id), id)
  }
  await many(COPIES / 2, async (n) => {
    const { text } = window(read(spoil(project, random)))
    if (!text) return
    const record = JSON.parse(text) as Json
    const id = ids[n % ids.length]
    await same('withoutField', record, () => withoutField(record as Project, id), id)
    await same('pictures', record, () => projectImageCells(record as Project))
  })
})

test('R-645: groups of components and older exports are brought up to date the same', async () => {
  const group = { kind: 'group', cells: [{ kind: 'name' }] }
  const old = {
    cells: [group, { kind: 'name', children: [group, 1] }],
    group,
    list: [[group], null],
  }
  await same('withoutGroupCells', old, () => withoutGroupCells(old))
  const cells = (text: string) => [{ text }]
  for (const value of [
    {
      name: 'a',
      mediaCategory: 'x',
      contentCells: { album: cells('a'), video: cells('v'), manga: cells('m') },
    },
    {
      mediaSourceCategory: 'video',
      contentCells: { album: cells('a'), video: cells('v') },
      name: 'b',
    },
    { mediaSourceCategory: 'video', contentCells: null },
    { contentCells: {} },
    {},
    null,
    'x',
  ]) {
    for (const kind of ['project', 'folder'] as const) {
      await same('package', value, () => migrateRecord(1, structuredClone(value), kind), kind)
    }
  }
})

test('R-645: the list of an export is checked the same', async () => {
  const random = randomOf(SEED + 2)
  const paths = [
    '.morph/folder.json', 'a/.media-viewer/projects/p-1.json', '名/.MORPH/assets/a_1.png', '.morph/subtitles/s.vtt',
    '.morph/projects/.json', '.morph/assets/a.exe', '.morph/assets/a.b.png', 'folder.json', '../.morph/folder.json',
    '/.morph/folder.json', 'a//.morph/folder.json', 'C:/.morph/folder.json', 'a\\.morph/folder.json', '.morph',
    '.morph/x/folder.json', '.morph/folder.json/', '.morph/.morph/folder.json', '', `${'a/'.repeat(600)}.morph/folder.json`,
    '.morph/folder.json.bak', '.morph/projects/專案.json', './.morph/folder.json',
  ] // prettier-ignore
  for (const path of paths) {
    await same('path', path, () => [exportPathRole(path) ?? null, normalizeExportPath(path)])
  }
  const manifest = {
    kind: 'media-viewer.project-export',
    schemaVersion: 2,
    exportedAt: '2026-12-18T04:05:06.789Z',
    appVersion: '1',
    projectId: 'p-1',
    projectName: 'P',
    files: paths.slice(0, 4).map((path, size) => ({ path, sha256: 'a0'.repeat(32), size })),
  }
  const check = (value: unknown) => same('manifest', value, () => void checkManifest(value))
  assert.equal((await check(manifest)).error, undefined)
  const twice = { ...manifest.files[0], path: '.MEDIA-viewer/folder.json' }
  await check({ ...manifest, files: [...manifest.files, twice] })
  await check({ ...manifest, schemaVersion: 3 })
  await many(COPIES / 4, () => check(spoil(manifest, random)))
})

test('R-645: values, dates and searches are read the same', async () => {
  // A time with a zone is tried for recent years only: Windows does not know older rules of summer time.
  const dates = [
    '2020-02-29', '2021-02-29', '2020-2-9', '2020/11/12', '2020.1.2', '2020-11-12T10:05', '2020-11-12 10:05:07',
    '2020-11-12T10:05:00', '2020-11-12t10:05:07z', '2020-11-12T23:59:59.999Z', '2020-11-12T10:05.5Z',
    '2020-11-12T10:05+09', '2020-11-12 10:05-0530', '2020-11-12T10:05+05:45', '2020-11-12T10:05+24:00',
    '2020-11-12T10:60', '2020-11-12T24:00', '1999-12-31T20:00:00-11:00', '2020年11月12日', '2020 年 1 月 2 日',
    '12 Nov, 2020', '12 Nov. 2020', 'Nov 12, 2020', 'Sept 5 2001', 'march  5,  2001', 'Ma 5, 2001', '31 Apr 2020',
    'Nov. 2020', '2020', '2020-11', '', ' 2020-11-12 ', '\u00a02020-11-12\ufeff', 'x'.repeat(101), '0000-01-01',
    '0000-00-00', '2020-11-12T10:05:60', '2020-11-12T10:05Zx', '２020-11-12', '1970-01-01T00:00Z', '1990-01-01T00:00Z',
  ] // prettier-ignore
  const urls = [
    'http://a', 'https://a.b/c d', 'HTTP://A', 'ftp://a', 'http://', 'http:a', 'http:\\\\a', 'https://u@a', 'https://:@a',
    'https://u:p@a', ' https://a ', 'https://例え.jp/あ', 'https://a:99999/', 'https://[::1]/', 'https://1.2.3/', 'a',
    'https://a/' + 'b'.repeat(10000), 'https://a%zz/', 'https://xn--/', 'javascript:alert(1)',
  ] // prettier-ignore
  const others = [
    null, true, 1, 1.5, [], ['a'], [''], ['a', 1], Array(201).fill('a'), ['a'.repeat(101)], {}, 'a'.repeat(10001),
    '😀'.repeat(5001), '😀'.repeat(50),
  ] // prettier-ignore
  const kinds = [
    'string',
    'tags',
    'number',
    'datetime',
    'boolean',
    'enum',
    'url',
    'date',
    'other',
    '',
  ]
  for (const value of [...dates, ...urls, ...others]) {
    for (const kind of kinds) await same('valid', value, () => validFieldValue(kind, value), kind)
    for (const kind of ['date', 'datetime'] as const) {
      await same('readDate', value, () => readDate(value, kind) ?? null, kind)
      await same('textAsDate', value, () => textAsDate(value, kind) ?? null, kind)
    }
  }
  for (const a of kinds) {
    for (const b of kinds) {
      await same('dateOrText', a, () => dateOrText(a, b), b)
      for (const more of [[], ['string'], ['date', 'string'], ['datetime', 'string', 'string']]) {
        await same('unifyTarget', [a, b, ...more], () => unifyTarget([a, b, ...more]) ?? null)
      }
    }
  }
  const { fields, parse, keys } = json('search-queries') as Json
  const queries = [
    ...parse.map((one: Json) => one.query),
    ...keys.map((one: Json) => one.key + ':x'),
  ]
  for (const query of queries) {
    await same('stabilize', query, () => stabilizeQuery(query, fields), '', fields)
  }
})
