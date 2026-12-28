// R-750: which numbers of their own the visual check finds in a screen, and how it compares them with the baseline.
import assert from 'node:assert/strict'
import { test } from 'node:test'

// @ts-expect-error - a plain .mjs tooling module without type declarations
import { compareCounts, countKinds, fixedValues, lowered } from '../scripts/check-visual.mjs'

const kinds = (file: string, source: string) =>
  fixedValues(file, source).map(({ line, kind }: { line: number; kind: string }) => [line, kind])

test('a style sheet: every kind of fixed value, with its line', () => {
  const css = `.a { color: #fff; font-size: 13px; }
.b {
  border-radius: 8px;
  box-shadow: 0 8px 24px var(--shadow);
  transition: opacity .15s ease, color var(--motion);
  z-index: 400;
  font-weight: 700;
}`
  assert.deepEqual(kinds('src/ui/a.css', css), [
    [1, 'color'],
    [1, 'font-size'],
    [3, 'radius'],
    [4, 'shadow'],
    [5, 'time'],
    [6, 'layer'],
    [7, 'font-weight'],
  ])
})

test('variables, small orders, lines, rings and circles are no fixed values', () => {
  const css = `.a:hover { color: var(--text, var(--muted)); font-size: 1.2em; font-weight: 600; z-index: 20; }
.b { border: 1px solid var(--line); border-radius: 50%; box-shadow: 0 0 0 2px var(--accent); }
.c { border-radius: var(--radius, 8px); transition: visibility 0s linear var(--motion-fast); z-index: -1; }
/* .d { color: #fff; } */
.e { box-shadow: inset 3px 0 var(--accent); background: color-mix(in srgb, var(--accent) 8%, transparent); }`
  assert.deepEqual(kinds('src/ui/a.css', css), [])
})

test('a reason on the line, and the file that defines the variables', () => {
  const css = `:root { --line: #333; }
.a { color: #fff; } /* fixed: on a picture */
.b { color: #fff; }`
  assert.deepEqual(kinds('src/ui/a.css', css), [
    [1, 'color'],
    [3, 'color'],
  ])
  assert.deepEqual(kinds('src/ui/themes/themes.css', css), [[3, 'color']])
})

test('code: segments, tabs and folds come from the shared components', () => {
  const code = `<SegmentedControl data={modes} />
<Tabs value={tab}>
<Collapse in={open}>
<details open>
<Segments label="x" /><SlidingTabs /><Details summary="x" /><Fold open />`
  assert.deepEqual(kinds('src/ui/a.tsx', code), [
    [1, 'own-switch'],
    [2, 'own-switch'],
    [3, 'own-switch'],
    [4, 'own-switch'],
  ])
  assert.deepEqual(kinds('src/ui/common/Fold.tsx', '<details open>'), [])
})

test('code: styles and props, icon buttons and system questions', () => {
  const code = `// #fff, zIndex: 900
const style = { fontSize: 12, borderRadius: 8, color: '#abcdef', zIndex: 3 }
const tip = { zIndex: 450 }
const free = { zIndex: 'var(--layer-top)', borderRadius: '50%', fontSize: '1.1em', duration: 0 }
node.animate(frames, { duration: 180 })
if (window.confirm(question)) props.confirm()
<ActionIcon variant="subtle"><TipIconButton /></ActionIcon>
<Text fw={700} fz={12}>{user.confirm(1)}</Text>
<Text fw={600} accept="image/*" title="https://example.com">#1</Text>`
  assert.deepEqual(kinds('src/ui/a.tsx', code), [
    [2, 'color'],
    [2, 'font-size'],
    [2, 'radius'],
    [3, 'layer'],
    [5, 'time'],
    [6, 'system-confirm'],
    [7, 'action-icon'],
    [8, 'font-size'],
    [8, 'font-weight'],
  ])
  assert.deepEqual(kinds('src/ui/common/TipIconButton.tsx', '<ActionIcon />'), [])
})

test('the baseline catches what is new and only goes down', () => {
  const baseline = { 'a.css': { color: 3, radius: 1 }, 'gone.css': { time: 2 } }
  const counts = {
    'a.css': countKinds([{ kind: 'color' }, { kind: 'radius' }, { kind: 'radius' }]),
    'new.css': { layer: 1 },
  }
  const { above, below } = compareCounts(baseline, counts)
  assert.deepEqual(above, [
    { file: 'a.css', kind: 'radius', count: 2, allowed: 1 },
    { file: 'new.css', kind: 'layer', count: 1, allowed: 0 },
  ])
  assert.deepEqual(below, [
    { file: 'a.css', kind: 'color', count: 1, allowed: 3 },
    { file: 'gone.css', kind: 'time', count: 0, allowed: 2 },
  ])
  assert.deepEqual(lowered(baseline, counts), { 'a.css': { color: 1, radius: 1 } })
})
