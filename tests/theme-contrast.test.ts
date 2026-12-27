import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { DEFAULT_THEME, mergeMantineTheme } from '@mantine/core'

import { cssVariables, palettes, tagPalettes, variantColors } from '../src/ui/themes/mantineTheme'

// WCAG contrast of the colours the three themes use for text, so a palette tweak cannot quietly make text hard to read.
const css = fs.readFileSync('src/ui/themes/themes.css', 'utf8')

function tokens(theme: string): Record<string, string> {
  const block = css
    .split('}')
    .find((part) => part.includes(`[data-theme='${theme}']`) && part.includes('--app-bg'))
  assert.ok(block, theme)
  return Object.fromEntries(
    [...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((match) => [match[1], match[2].trim()])
  )
}

type Colour = [number, number, number, number]

function parse(value: string): Colour | undefined {
  const match = /^#([0-9a-f]{3,8})$/i.exec(value)
  if (!match) return undefined
  let hex = match[1]
  if (hex.length <= 4) hex = [...hex].map((char) => char + char).join('')
  const part = (index: number) => parseInt(hex.slice(index, index + 2), 16)
  return [part(0), part(2), part(4), hex.length === 8 ? part(6) / 255 : 1]
}

// A translucent colour is judged as it looks over what is behind it.
function over(top: Colour, bottom: Colour): Colour {
  const alpha = top[3]
  return [0, 1, 2].map((i) => top[i] * alpha + bottom[i] * (1 - alpha)).concat(1) as Colour
}

function luminance(colour: Colour) {
  const channel = (value: number) => {
    const x = value / 255
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(colour[0]) + 0.7152 * channel(colour[1]) + 0.0722 * channel(colour[2])
}

function ratio(a: Colour, b: Colour) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (light + 0.05) / (dark + 0.05)
}

// [text colour, background colour, minimum ratio]. 4.5 is WCAG AA for normal text, 3 for icons and focus frames.
const pairs: [string, string, number][] = [
  ['text', 'app-bg', 4.5],
  ['text', 'surface', 4.5],
  ['text', 'panel', 4.5],
  ['text', 'sidebar', 4.5],
  ['text', 'titlebar', 4.5],
  ['text', 'hover', 4.5],
  ['muted', 'app-bg', 4.5],
  ['muted', 'surface', 4.5],
  ['muted', 'inset', 4.5],
  ['muted', 'hover', 4.5],
  ['muted', 'panel', 4.5],
  ['muted', 'sidebar', 4.5],
  ['accent-ink', 'panel', 4.5],
  ['accent-ink', 'app-bg', 4.5],
  ['selected-text', 'selected', 4.5],
  ['error', 'surface', 4.5],
  ['error', 'panel', 4.5],
  ['error', 'app-bg', 4.5],
  ['text', 'overlay', 4.5],
  ['warning', 'warning-bg', 4.5],
  ['warning', 'surface', 4.5],
  ['warning', 'panel', 4.5],
  ['warning', 'titlebar', 4.5],
  ['accent-contrast', 'accent', 4.5],
  // The focus frame, and icons in the accent colour.
  ['accent', 'app-bg', 3],
  ['accent', 'surface', 3],
  ['accent', 'panel', 3],
  ['accent', 'sidebar', 3],
  ['accent', 'titlebar', 3],
  ['accent', 'inset', 3],
  ['accent', 'hover', 3],
  // The focus frame of a chosen tab or segment lies around its fill.
  ['selected-text', 'inset', 3],
  ['selected-text', 'panel', 3],
]

for (const theme of ['dark', 'glass', 'paper']) {
  test(`the ${theme} theme keeps text readable`, () => {
    const set = tokens(theme)
    const base = parse(set['app-bg'])!
    const colour = (key: string) => {
      const parsed = parse(set[key])
      assert.ok(parsed, `${theme}: ${key} is not a plain hex colour`)
      return over(parsed, base)
    }
    for (const [foreground, background, minimum] of pairs) {
      const back = colour(background)
      const value = ratio(over(colour(foreground), back), back)
      assert.ok(
        value >= minimum,
        `${theme}: ${foreground} on ${background} is ${value.toFixed(2)}, needs ${minimum}`
      )
    }
  })
}

for (const theme of ['dark', 'glass', 'paper']) {
  // R-703: the tree's minimap covers everything outside the view with this mask; an opaque one hides the folders there.
  test(`the ${theme} theme shows minimap folders outside the view`, () => {
    const set = tokens(theme)
    const base = parse(set['app-bg'])!
    const mask = parse(set['tree-map-mask'].replace('var(--surface)', set.surface))
    assert.ok(mask, `${theme}: tree-map-mask is not a plain hex colour`)
    const map = over(parse(set.inset)!, base)
    const value = ratio(over(mask, over(parse(set.accent)!, map)), over(mask, map))
    assert.ok(value >= 1.25, `${theme}: a covered folder is ${value.toFixed(2)}, needs 1.25`)
  })
}

// The colour a value such as "var(--accent)" or "color-mix(in srgb, var(--error) 12%, transparent)" gives.
function resolve(value: string, set: Record<string, string>): Colour {
  if (value === 'transparent') return [0, 0, 0, 0]
  const plain = parse(value)
  if (plain) return plain
  const name = /^var\(--([\w-]+)\)$/.exec(value)
  if (name) return resolve(set[name[1]], set)
  const mix = /^color-mix\(in srgb, (.+) ([\d.]+)%, (.+)\)$/.exec(value)
  assert.ok(mix, 'not a theme colour: ' + value)
  const [first, second, share] = [resolve(mix[1], set), resolve(mix[3], set), Number(mix[2]) / 100]
  const alpha = first[3] * share + second[3] * (1 - share)
  const part = (i: number) =>
    alpha ? (first[i] * first[3] * share + second[i] * second[3] * (1 - share)) / alpha : 0
  return [part(0), part(1), part(2), alpha]
}

const mantine = mergeMantineTheme(DEFAULT_THEME, {
  colors: { ...palettes, ...tagPalettes },
  primaryColor: 'accent',
})
const tagHues = ['pink', 'grape', 'violet', 'cyan', 'indigo', 'lime', ...Object.keys(tagPalettes)]
const variants = ['filled', 'light', 'outline', 'subtle', 'transparent', 'default']

for (const theme of ['dark', 'glass', 'paper']) {
  // R-753: what Mantine really draws, not only our own variables.
  test(`the ${theme} theme keeps Mantine buttons and badges readable`, () => {
    const usual = tokens(theme)
    // A selected card or row changes these for everything on it (themes.css).
    const chosen: Record<string, string> = { ...usual, 'accent-contrast': usual.selected }
    for (const key of ['text', 'muted', 'accent', 'accent-ink', 'warning', 'error']) {
      chosen[key] = usual['selected-text']
    }
    const base = parse(usual['app-bg'])!
    // Mantine's own values for the other hues, as its default-css-variables.css has them.
    const [ink, fill, share, hover] = theme === 'dark' ? [3, 6, 15, 20] : [6, 6, 10, 12]
    for (const hue of tagHues) {
      const tint = (percent: number) =>
        `color-mix(in srgb, ${mantine.colors[hue][fill]} ${percent}%, transparent)`
      usual[`mantine-color-${hue}-light-color`] = mantine.colors[hue][ink]
      usual[`mantine-color-${hue}-light`] = tint(share)
      usual[`mantine-color-${hue}-light-hover`] = tint(hover)
    }
    const check = (set: Record<string, string>, color: string, variant: string, on: string) => {
      const look = variantColors({ color, variant, theme: mantine })
      const under = over(resolve(set[on], set), base)
      for (const state of ['background', 'hover'] as const) {
        const ink = (state === 'hover' && look.hoverColor) || look.color
        const back = over(resolve(look[state], set), under)
        const value = ratio(over(resolve(ink, set), back), back)
        const where = `${theme}: ${color} ${variant} (${state}) on ${on}`
        assert.ok(value >= 4.5, `${where} is ${value.toFixed(2)}, needs 4.5`)
      }
    }
    for (const color of ['accent', 'orange', 'red', 'gray']) {
      for (const variant of variants) {
        for (const on of ['app-bg', 'surface', 'panel']) check(usual, color, variant, on)
        check(chosen, color, variant, 'selected')
      }
    }
    for (const hue of tagHues) check(usual, hue, 'light', 'surface')
  })

  test(`the ${theme} theme keeps a dialog readable over the dimmed page`, () => {
    const set = tokens(theme)
    const dimmed = over(parse(set['modal-backdrop'])!, parse(set['app-bg'])!)
    const dialog = over(parse(set.panel)!, dimmed)
    for (const key of ['text', 'muted', 'error', 'warning', 'accent-ink']) {
      const value = ratio(parse(set[key])!, dialog)
      assert.ok(value >= 4.5, `${theme}: ${key} in a dialog is ${value.toFixed(2)}, needs 4.5`)
    }
  })
}

const uiFiles = (end: string) =>
  (fs.readdirSync('src/ui', { recursive: true }) as string[])
    .filter((file) => file.endsWith(end))
    .map((file) => ({ file, text: fs.readFileSync('src/ui/' + file, 'utf8') }))

test('no Mantine palette of its own reaches the screen', () => {
  const { light, dark } = cssVariables(mantine)
  const steps = Object.entries(palettes).flatMap(([name, colours]) =>
    colours.map((colour, i) => [`--mantine-color-${name}-${i}`, colour])
  )
  const connected: Record<string, string> = { ...Object.fromEntries(steps), ...light, ...dark }
  for (const [name, value] of Object.entries(connected)) {
    assert.ok(!/#|rgba?\(|hsla?\(/.test(value), `${name} is the fixed colour ${value}`)
  }
  // Our style sheets and those of every Mantine component in use read only connected variables.
  const own = uiFiles('.css')
  const imports = own.find(({ file }) => file.endsWith('mantine.css'))!.text
  const library = [...imports.matchAll(/'(@mantine\/core\/styles\/([\w-]+)\.css)'/g)]
    .filter((match) => match[2] !== 'default-css-variables')
    .map((match) => ({
      file: match[1],
      text: fs.readFileSync('node_modules/' + match[1], 'utf8'),
    }))
  assert.ok(library.length > 30)
  for (const { file, text } of [...own, ...library]) {
    for (const [name] of text.matchAll(/--mantine-color-(?!scheme)[\w-]+/g)) {
      assert.ok(connected[name], `${file} uses ${name}, which mantineTheme.ts does not connect`)
    }
  }
  // A colour name on a component is one of ours.
  for (const { file, text } of uiFiles('.tsx')) {
    for (const [, name] of text.matchAll(/\s(?:color|c|bg)="([a-z]+)[^"]*"/g)) {
      assert.ok(palettes[name] || name === 'dimmed', `${file} uses the Mantine colour ${name}`)
    }
  }
})
