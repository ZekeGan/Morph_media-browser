// R-750: keeps numbers of their own out of the screens, so a look is changed in one place (docs/specs/UI_STYLE.md).
// Counts them per file under src/ui and compares with scripts/visual-baseline.json: more than there fails, and the
// baseline only goes down. Run by check-static.mjs.
//   node scripts/check-visual.mjs            check
//   node scripts/check-visual.mjs --update   lower the baseline to what is left; it never raises a count
//   node scripts/check-visual.mjs --init     write the first baseline
// `fixed: why` in a comment on the same line lets that line keep its number.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { root } from './areas.mjs'

const baselineFile = path.join(root, 'scripts/visual-baseline.json')

const useInstead = {
  color: 'a colour of the theme: var(--text), var(--muted), var(--line), var(--accent) …',
  'font-size': 'var(--font-note|compact|list|body|title|display), or Text size',
  'font-weight': '400, 500 or 600, or var(--weight-*)',
  radius: 'var(--radius), var(--radius-small), var(--radius-round) or 50%',
  shadow: 'var(--shadow-float) or var(--shadow-dialog)',
  time: 'var(--motion-fast) or var(--motion); in code src/ui/common/motion.ts',
  layer: 'var(--layer-*); -1 to 20 is fine inside one component',
  'action-icon': 'TipIconButton',
  'system-confirm': 'ConfirmBar',
  'own-switch':
    'Segments, SlidingTabs, Fold or Details of src/ui/common, which slide and centre by themselves',
}

// Files whose job is to name such values, and which kinds they may name (all of them without a list).
const exempt = {
  'src/ui/themes/mantineTheme.ts': { why: 'hands the variables to Mantine' },
  'src/ui/common/motion.ts': { why: 'the times of themes.css for animations started from code' },
  'src/ui/cells/EnumColors.tsx': { why: 'colours the person picks for a value', kinds: ['color'] },
  'src/ui/cells/CellStyleEditor.tsx': {
    why: 'colours the person picks for a component',
    kinds: ['color'],
  },
  'src/ui/cells/cellStyle.ts': {
    why: 'the look the person gave a component',
    kinds: ['color', 'font-weight', 'radius'],
  },
  'src/ui/common/Fold.tsx': { why: 'the shared fold itself', kinds: ['own-switch'] },
  'src/ui/common/TipIconButton.tsx': {
    why: 'the shared icon button itself',
    kinds: ['action-icon'],
  },
}
// Here the variables get their values; the rules of the same file are checked.
const variablesFile = 'src/ui/themes/themes.css'

const colour =
  /#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})(?![\w-])|\b(?:rgb|hsl)a?\(\s*[\d.]|\b(?:hwb|lab|lch|oklab|oklch)\(/i
const plainColour = /(?<![\w-])(?:white|black)(?![\w-])/
const length = /(?<![\w.#-])(\d*\.?\d+)(?:px|rem|pt|vw|vh)\b/g
const seconds = /(?<![\w.#-])(\d*\.?\d+)m?s\b/g
const lengths = (value) => [...value.matchAll(length)].map((match) => Number(match[1]))
const hasTime = (value) => [...value.matchAll(seconds)].some((match) => Number(match[1]) > 0)
const isOtherWeight = (value) =>
  /\b(?:bold|bolder|lighter)\b/.test(value) ||
  [...value.matchAll(/(?<![\w.#-])(\d{3})(?![\w.%])/g)].some(
    (match) => !['400', '500', '600'].includes(match[1])
  )
// A ring or a line drawn with a shadow has no blur (the third number) and is no shadow in the sense of the standard.
const isBlurred = (value) =>
  withoutVariables(value)
    .replace(/\([^()]*\)/g, '')
    .split(',')
    .some((layer) => {
      const numbers = layer.match(/(?<![\w.#-])-?\d*\.?\d+(?:px|rem|em)?(?![\w.%])/g) ?? []
      return numbers.length > 2 && parseFloat(numbers[2]) > 0
    })

// Blanks out what `pattern` finds but keeps the length, so places in the text stay where they are.
const blank = (text, pattern) => text.replace(pattern, (found) => found.replace(/[^\n]/g, ' '))

function withoutVariables(value) {
  let text = value
  for (let before = ''; before !== text;) {
    before = text
    text = blank(text, /var\([^()]*\)/g)
  }
  return text
}

function cssKinds(property, value) {
  const kinds = []
  const own = withoutVariables(value)
  const named = /color|background|border|outline|fill|stroke|shadow/.test(property)
  if (colour.test(value) || (named && plainColour.test(own))) kinds.push('color')
  if (property.startsWith('--')) return kinds
  if ((property === 'font-size' || property === 'font') && lengths(own).some((n) => n > 0)) {
    kinds.push('font-size')
  }
  if (property === 'font-weight' || property === 'font') {
    if (isOtherWeight(own)) kinds.push('font-weight')
  }
  if (/^border-.*radius$/.test(property) && lengths(own).some((n) => n > 1)) kinds.push('radius')
  if (/^(?:box|text)-shadow$/.test(property) && isBlurred(value)) kinds.push('shadow')
  if (/drop-shadow\(/.test(value)) kinds.push('shadow')
  if (/^(?:transition|animation)/.test(property) && hasTime(own)) kinds.push('time')
  if (property === 'z-index' && isLayer(own)) kinds.push('layer')
  return kinds
}

const isLayer = (value) => {
  const number = Number(value.match(/-?\d+/)?.[0] ?? 0)
  return number > 20 || number < -1
}

function inStyles(file, source) {
  const text = blank(source, /\/\*[^]*?\*\//g)
  const found = []
  let start = 0
  for (const { index, 0: mark } of text.matchAll(/[{};]|$/g)) {
    const declaration = mark !== '{' && /^(\s*)([\w-]+)\s*:([^]*)$/.exec(text.slice(start, index))
    if (declaration) {
      const [, space, property, value] = declaration
      const isDefinition = file === variablesFile && property.startsWith('--')
      for (const kind of isDefinition ? [] : cssKinds(property, value)) {
        found.push({ kind, at: start + space.length, text: `${property}:${value}`.trim() })
      }
    }
    start = index + 1
  }
  return found
}

// What follows a name in an object (`zIndex: 5`, `zIndex: '5px'`) or a tag (`zIndex={5}`, `zIndex="5px"`).
const given = (name) =>
  new RegExp(`(?<![\\w-])(?:${name})(?:=\\{?|\\??:)\\s*(['"\`]?)(-?[\\w.#%][^'"\`\\n,;}]*)`, 'g')
const codeRules = [
  ['color', new RegExp(`['"\`][^'"\`\\n]*?(?:${colour.source})`, 'gi')],
  [
    'font-size',
    given('fontSize|fz'),
    (value) => /^\d/.test(value) && !/^[\d.]+(?:em|%)/.test(value),
  ],
  ['font-weight', given('fontWeight|fw'), isOtherWeight],
  [
    'radius',
    given('\\w*[bB]orderRadius|radius'),
    (value) => /^\d+(?:px)?\s*$/.test(value) && parseFloat(value) > 1,
  ],
  ['shadow', /(?<![\w-])(?:boxShadow|textShadow)(?:=\{?|:)\s*['"`]([^'"`]*)/g, isBlurred],
  ['time', given('duration'), (value) => parseFloat(value) > 0],
  ['time', /['"`][^'"`\n]*?(?<![\w.])\d*\.?\d+ms\b/g],
  [
    'time',
    /(?<![\w-])(?:transition|animation)(?:Duration|Delay)?:\s*['"`]([^'"`]*?\ds\b[^'"`]*)/g,
    hasTime,
  ],
  ['layer', given('zIndex'), (value) => /^-?\d/.test(value) && isLayer(value)],
  ['action-icon', /<ActionIcon(?=[\s>/])/g],
  // R-787, R-789, R-790: a second kind of segments, tabs or folds is how icons got out of line again and again.
  ['own-switch', /<(?:SegmentedControl|Tabs|Collapse|details)(?=[\s>/])/g],
  ['system-confirm', /(?<![\w.$])(?:(?:window|globalThis)\.)?confirm\(/g],
]

function inCode(source) {
  const comments = /(?<=^|[\s{(,;])(?:\/\*[^]*?\*\/|\/\/[^\n]*)/gm
  const text = blank(source, comments)
  return codeRules.flatMap(([kind, pattern, isOwn]) =>
    [...text.matchAll(pattern)]
      .filter((match) => !isOwn || isOwn(match.at(-1)))
      .map((match) => ({ kind, at: match.index, text: match[0].trim() }))
  )
}

/** Every number of its own in one file: the line, the kind and the text that holds it. */
export function fixedValues(file, source) {
  const lines = source.split('\n')
  const starts = [0]
  for (const line of lines) starts.push(starts.at(-1) + line.length + 1)
  const skipped = exempt[file]
  return (file.endsWith('.css') ? inStyles(file, source) : inCode(source))
    .filter(({ kind }) => !skipped || (skipped.kinds && !skipped.kinds.includes(kind)))
    .map(({ kind, at, text }) => ({
      line: starts.findLastIndex((start) => start <= at) + 1,
      kind,
      text,
    }))
    .filter(({ line }) => !/\/[*/].*\bfixed:/.test(lines[line - 1]))
    .sort((a, b) => a.line - b.line)
}

export function countKinds(found) {
  const counts = {}
  for (const { kind } of found) counts[kind] = (counts[kind] ?? 0) + 1
  return counts
}

/** Where `counts` is above and below `baseline`; both are { file: { kind: count } }. */
export function compareCounts(baseline, counts) {
  const above = []
  const below = []
  for (const file of new Set([...Object.keys(baseline), ...Object.keys(counts)])) {
    for (const kind of Object.keys(useInstead)) {
      const allowed = baseline[file]?.[kind] ?? 0
      const count = counts[file]?.[kind] ?? 0
      if (count > allowed) above.push({ file, kind, count, allowed })
      if (count < allowed) below.push({ file, kind, count, allowed })
    }
  }
  return { above, below }
}

/** The baseline with every count that went down; what is new or went up stays as it was. */
export function lowered(baseline, counts) {
  const next = {}
  for (const [file, kinds] of Object.entries(baseline)) {
    const left = Object.entries(kinds)
      .map(([kind, allowed]) => [kind, Math.min(allowed, counts[file]?.[kind] ?? 0)])
      .filter(([, count]) => count > 0)
    if (left.length) next[file] = Object.fromEntries(left)
  }
  return next
}

function screenFiles(dir = path.join(root, 'src/ui')) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return screenFiles(full)
    return /\.(css|tsx?)$/.test(entry.name) ? [path.relative(root, full).replaceAll('\\', '/')] : []
  })
}

// The lines changed since the last commit, to show the new number and not all of its kind in the file.
function changedLines(file) {
  const { stdout } = spawnSync('git', ['diff', '-U0', 'HEAD', '--', file], {
    cwd: root,
    encoding: 'utf8',
  })
  const changed = new Set()
  for (const [, from, count = '1'] of (stdout ?? '').matchAll(/^@@ \S+ \+(\d+)(?:,(\d+))? @@/gm)) {
    for (let i = 0; i < Number(count); i++) changed.add(Number(from) + i)
  }
  return changed
}

function main() {
  const found = new Map(
    screenFiles().map((file) => [
      file,
      fixedValues(file, fs.readFileSync(path.join(root, file), 'utf8').replaceAll('\r\n', '\n')),
    ])
  )
  const counts = Object.fromEntries(
    [...found]
      .filter(([, hits]) => hits.length)
      .map(([file, hits]) => [file, countKinds(hits)])
      .sort(([a], [b]) => (a < b ? -1 : 1))
  )
  const save = (baseline) =>
    fs.writeFileSync(baselineFile, JSON.stringify(baseline, null, 2) + '\n')
  const total = (all) =>
    Object.values(all).reduce(
      (sum, kinds) => sum + Object.values(kinds).reduce((part, count) => part + count, 0),
      0
    )
  const exists = fs.existsSync(baselineFile)

  if (process.argv.includes('--init')) {
    if (exists) {
      console.error('scripts/visual-baseline.json is there already; --update lowers it.')
      return 1
    }
    save(counts)
    console.log(`Visual baseline written: ${total(counts)} fixed values.`)
    return 0
  }
  if (!exists) {
    console.log(
      `Visual check skipped: no scripts/visual-baseline.json yet (${total(counts)} fixed values).`
    )
    return 0
  }

  const baseline = JSON.parse(fs.readFileSync(baselineFile, 'utf8'))
  if (process.argv.includes('--update')) save(lowered(baseline, counts))
  const { above, below } = compareCounts(baseline, counts)
  for (const { file, kind, count, allowed } of above) {
    const hits = found.get(file).filter((hit) => hit.kind === kind)
    const changed = changedLines(file)
    const fresh = hits.filter((hit) => changed.has(hit.line))
    console.error(`${file}: ${count} × ${kind}, ${allowed} allowed. Use ${useInstead[kind]}`)
    for (const { line, text } of fresh.length ? fresh : hits) {
      console.error(`  ${file}:${line}: ${text.replace(/\s+/g, ' ').slice(0, 100)}`)
    }
  }
  if (above.length) {
    console.error(
      'Fixed values in the screens (docs/specs/UI_STYLE.md); a value that has to stay says why on its line: fixed: why'
    )
    return 1
  }
  if (below.length && !process.argv.includes('--update')) {
    console.log(
      `Visual check: ${total(baseline) - total(counts)} fixed values fewer than the baseline; run node scripts/check-visual.mjs --update`
    )
  }
  console.log(`Visual check passed (${total(counts)} fixed values left).`)
  return 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main())
}
