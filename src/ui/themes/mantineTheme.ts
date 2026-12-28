// Connects Mantine's own colours and sizes to the variables in themes.css (R-753, R-750), so every component follows
// the three themes.
// Mantine reads its palettes in two ways: as CSS variables in its style sheets (cssVariables) and as the colours of a
// variant such as "filled" or "light" (variantColors). Both end in our variables; nothing here names a colour value.
import {
  type CSSVariablesResolver,
  DEFAULT_THEME,
  defaultVariantColorsResolver,
  type MantineColorsTuple,
  type MantineThemeOverride,
  type VariantColorsResolver,
} from '@mantine/core'

type Role = {
  fill: string
  onFill: string
  text: string
  // Text on the role's own light background, a little closer to the main text to stay readable there.
  onLight: string
}

const role = (name: string, onFill: string, text = name): Role => ({
  fill: `var(${name})`,
  onFill: `var(${onFill})`,
  text: `var(${text})`,
  onLight: `color-mix(in srgb, var(${text}) 75%, var(--text))`,
})

const accent = role('--accent', '--accent-contrast', '--accent-ink')
const warning = role('--warning', '--app-bg')
const error = role('--error', '--app-bg')
const neutral = role('--muted', '--app-bg')

// The names screens may give as `color`. Teal and blue were two more accents; now there is one.
const roles: Record<string, Role> = {
  accent,
  teal: accent,
  blue: accent,
  green: accent,
  orange: warning,
  yellow: warning,
  red: error,
  gray: neutral,
  dark: neutral,
}

const LINE = '1px solid transparent'
const tint = (color: string, percent: number) =>
  `color-mix(in srgb, ${color} ${percent}%, transparent)`
const fillHover = (fill: string) => `color-mix(in srgb, ${fill} 90%, var(--text))`

export const variantColors: VariantColorsResolver = (input) => {
  const name = input.color ?? input.theme.primaryColor
  const found = roles[name]
  const variant = input.variant
  if (variant === 'default') {
    return {
      background: 'var(--surface)',
      hover: 'var(--hover)',
      color: 'var(--text)',
      border: '1px solid var(--line)',
    }
  }
  if (!found) {
    const usual = defaultVariantColorsResolver(input)
    // Tag categories keep Mantine's other hues; only their text moves towards the main text to be readable.
    if (variant === 'light' && name in input.theme.colors) {
      return { ...usual, color: `color-mix(in srgb, ${usual.color} 40%, var(--text))` }
    }
    // The person's own colour (a game button, a choice) has a white label in every theme.
    return variant === 'filled' ? { ...usual, color: 'white' } : usual
  }
  const { fill, onFill, text, onLight } = found
  switch (variant) {
    case 'filled':
      return { background: fill, hover: fillHover(fill), color: onFill, border: LINE }
    case 'light':
      return { background: tint(fill, 10), hover: tint(fill, 16), color: onLight, border: LINE }
    case 'outline':
      return {
        background: 'transparent',
        hover: 'var(--hover)',
        color: text,
        border: `1px solid ${text}`,
      }
    case 'subtle':
      return {
        background: 'transparent',
        hover: 'var(--hover)',
        color: text,
        border: LINE,
        ...(found === neutral ? { hoverColor: 'var(--text)' } : {}),
      }
    case 'transparent':
      return { background: 'transparent', hover: 'transparent', color: text, border: LINE }
    default:
      return defaultVariantColorsResolver(input)
  }
}

const same = (color: string) => Array<string>(10).fill(color) as unknown as MantineColorsTuple

// Mantine's greys by what its style sheets use each step for: light themes read "gray", the dark one "dark".
export const palettes: Record<string, MantineColorsTuple> = {
  ...Object.fromEntries(Object.entries(roles).map(([name, { fill }]) => [name, same(fill)])),
  gray: [
    'var(--hover)',
    'var(--hover)',
    'var(--line)',
    'var(--line)',
    'var(--line)',
    'var(--muted)',
    'var(--muted)',
    'var(--muted)',
    'var(--text)',
    'var(--text)',
  ],
  dark: [
    'var(--text)',
    'var(--muted)',
    'var(--muted)',
    'var(--muted)',
    'var(--line)',
    'var(--hover)',
    'var(--surface)',
    'var(--panel)',
    'var(--inset)',
    'var(--app-bg)',
  ],
}

// R-750: the steps of themes.css under Mantine's names, so `gap="xs"` or `size="sm"` means the same as in a style sheet.
const strongTitle = { fontWeight: 'var(--weight-strong)', lineHeight: 'var(--leading-tight)' }
const heading = (size: string) => ({ fontSize: `var(${size})`, lineHeight: 'var(--leading-tight)' })

export const dialogTitle = { fontSize: 'var(--font-title)', ...strongTitle }

export const steps: MantineThemeOverride = {
  fontSizes: {
    xs: 'var(--font-compact)',
    sm: 'var(--font-body)',
    md: 'var(--font-body)',
    lg: 'var(--font-title)',
    xl: 'var(--font-display)',
  },
  lineHeights: {
    xs: 'var(--leading-compact)',
    sm: 'var(--leading-body)',
    md: 'var(--leading-body)',
    lg: 'var(--leading-tight)',
    xl: 'var(--leading-tight)',
  },
  spacing: {
    xs: 'var(--space-xs)',
    sm: 'var(--space-sm)',
    md: 'var(--space-md)',
    lg: 'var(--space-lg)',
  },
  radius: { sm: 'var(--radius-small)', md: 'var(--radius)' },
  shadows: {
    md: 'var(--shadow-float)',
    lg: 'var(--shadow-float)',
    xl: 'var(--shadow-dialog)',
  },
  headings: {
    fontWeight: 'var(--weight-strong)',
    sizes: {
      h1: heading('--font-display'),
      h2: heading('--font-title'),
      h3: heading('--font-body'),
      h4: heading('--font-body'),
      h5: heading('--font-body'),
      h6: heading('--font-body'),
    },
  },
}

// The kinds of a tag (TagList) are told apart by colour, so these keep hues whose usual names are roles above.
export const tagPalettes: Record<string, MantineColorsTuple> = {
  tagBlue: DEFAULT_THEME.colors.blue,
  tagTeal: DEFAULT_THEME.colors.teal,
  tagOrange: DEFAULT_THEME.colors.orange,
  tagYellow: DEFAULT_THEME.colors.yellow,
}

export const cssVariables: CSSVariablesResolver = () => {
  const shared: Record<string, string> = {
    '--mantine-primary-color-contrast': 'var(--accent-contrast)',
    '--mantine-color-text': 'var(--text)',
    '--mantine-color-bright': 'var(--text)',
    '--mantine-color-body': 'var(--panel)',
    '--mantine-color-dimmed': 'var(--muted)',
    '--mantine-color-placeholder': 'var(--muted)',
    '--mantine-color-anchor': 'var(--accent-ink)',
    '--mantine-color-error': 'var(--error)',
    '--mantine-color-default': 'var(--surface)',
    '--mantine-color-default-hover': 'var(--hover)',
    '--mantine-color-default-color': 'var(--text)',
    '--mantine-color-default-border': 'var(--line)',
    '--mantine-color-disabled': 'var(--inset)',
    '--mantine-color-disabled-color': 'var(--muted)',
    '--mantine-color-disabled-border': 'var(--line)',
  }
  for (const [name, { fill, text, onLight }] of Object.entries(roles)) {
    Object.assign(shared, {
      [`--mantine-color-${name}-text`]: text,
      [`--mantine-color-${name}-filled`]: fill,
      [`--mantine-color-${name}-filled-hover`]: fillHover(fill),
      [`--mantine-color-${name}-light`]: tint(fill, 10),
      [`--mantine-color-${name}-light-hover`]: tint(fill, 16),
      [`--mantine-color-${name}-light-color`]: onLight,
      [`--mantine-color-${name}-outline`]: text,
      [`--mantine-color-${name}-outline-hover`]: 'var(--hover)',
    })
  }
  return {
    variables: {},
    // "white" is the surface of a light theme but the text of a dark one, and "black" the other way round.
    light: {
      ...shared,
      '--mantine-color-white': 'var(--surface)',
      '--mantine-color-black': 'var(--text)',
    },
    dark: {
      ...shared,
      '--mantine-color-white': 'var(--text)',
      '--mantine-color-black': 'var(--app-bg)',
    },
  }
}
