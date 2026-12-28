import {
  ActionIcon,
  Checkbox,
  MantineProvider,
  Menu,
  Modal,
  Popover,
  Rating,
  Switch,
  Tooltip,
} from '@mantine/core'
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} from 'react'

import type { LocaleId } from '../../shared/locales'
import type { ThemeId } from '../../shared/themes'

import { MOTION, MOTION_FAST } from '../common/motion'
import { setLocale, t as tr, useLocale } from '../i18n'
import { StartScreen } from '../shell/StartScreen'
import {
  cssVariables,
  dialogTitle,
  palettes,
  steps,
  tagPalettes,
  variantColors,
} from './mantineTheme'

export const themes = [
  {
    id: 'dark',
    name: '深色經典',
    scheme: 'dark',
  },
  {
    id: 'glass',
    name: '霧白玻璃',
    scheme: 'light',
  },
  {
    id: 'paper',
    name: '暖紙墨橘',
    scheme: 'light',
  },
] as const

// The last theme, so the window has its colours before the backend can be asked (R-633).
const LAST_THEME = 'morph.theme'

function lastTheme(): ThemeId {
  try {
    const id = localStorage.getItem(LAST_THEME)
    return themes.find((item) => item.id === id)?.id ?? 'dark'
  } catch {
    return 'dark'
  }
}

const ThemeContext = createContext<
  | {
      theme: ThemeId
      saved: ThemeId
      ready: boolean
      error: string
      locale: LocaleId
      savedLocale: LocaleId
      preview: (theme: ThemeId) => void
      previewLocale: (locale: LocaleId) => void
      save: (theme: ThemeId, locale: LocaleId) => Promise<void>
    }
  | undefined
>(undefined)

export function useAppTheme() {
  const value = useContext(ThemeContext)
  // i18n-ignore: a programming error seen only by developers
  if (!value) throw new Error('缺少主題提供者')
  return value
}

export function AppThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<ThemeId>(lastTheme)
  const [saved, setSaved] = useState<ThemeId>('dark')
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const locale = useLocale()
  const [savedLocale, setSavedLocale] = useState<LocaleId>('en')
  useEffect(() => {
    let alive = true
    window.desktop
      .workspace()
      .then(async (state) => {
        const id = state.prefs.theme ?? 'dark'
        const nextLocale = state.prefs.locale ?? 'en'
        await setLocale(nextLocale)
        if (alive) {
          setTheme(id)
          setSaved(id)
          setSavedLocale(nextLocale)
          setError(state.error ?? '')
          setReady(true)
        }
      })
      .catch((e) => {
        if (alive) {
          setTheme('dark')
          setError(String(e))
          setReady(true)
        }
      })
    return () => {
      alive = false
    }
  }, [])
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])
  useEffect(() => {
    if (!ready) return
    try {
      localStorage.setItem(LAST_THEME, saved)
    } catch {
      // The next start is dark until the backend answers.
    }
  }, [ready, saved])
  const definition = themes.find((item) => item.id === theme)!
  const save = async (id: ThemeId, locale: LocaleId) => {
    if (error) throw new Error(error)
    const state = await window.desktop.updateWorkspace({ action: 'appearance', theme: id, locale })
    const nextLocale = state.prefs.locale ?? 'en'
    await setLocale(nextLocale)
    setSaved(state.prefs.theme ?? 'dark')
    setTheme(state.prefs.theme ?? 'dark')
    setSavedLocale(nextLocale)
  }
  return (
    <ThemeContext.Provider
      value={{
        theme,
        saved,
        ready,
        error,
        locale,
        savedLocale,
        preview: setTheme,
        previewLocale: (next) => {
          void setLocale(next)
        },
        save,
      }}
    >
      <MantineProvider
        forceColorScheme={definition.scheme}
        cssVariablesResolver={cssVariables}
        theme={{
          ...steps,
          primaryColor: 'accent',
          colors: { ...palettes, ...tagPalettes },
          variantColorResolver: variantColors,
          // --radius is the theme's own: paper is square there.
          defaultRadius: 'md',
          fontFamily: "system-ui, 'Microsoft JhengHei', sans-serif",
          respectReducedMotion: true,
          components: {
            // An icon button without a colour of its own is muted until the mouse is on it.
            ActionIcon: ActionIcon.extend({
              vars: (_theme, props) => ({
                root:
                  props.variant === 'subtle' && !props.color
                    ? { '--ai-color': 'var(--muted)', '--ai-hover-color': 'var(--text)' }
                    : {},
              }),
            }),
            // R-774: with the radius of a button a box this small is a circle and reads as a radio button.
            Checkbox: Checkbox.extend({
              defaultProps: { radius: 'calc(var(--radius-small) / 2)' },
            }),
            Modal: Modal.extend({
              defaultProps: {
                transitionProps: { transition: 'pop', duration: MOTION },
                closeButtonProps: { 'aria-label': tr('關閉') },
              },
              styles: { title: dialogTitle },
            }),
            Menu: Menu.extend({
              defaultProps: { transitionProps: { transition: 'pop', duration: MOTION_FAST } },
            }),
            Popover: Popover.extend({
              defaultProps: { transitionProps: { transition: 'pop', duration: MOTION_FAST } },
            }),
            // Gold stars, apart from the accent and the warning colour.
            Rating: Rating.extend({ defaultProps: { color: 'var(--star)' } }),
            // A solid thumb: Mantine's dot inside it looks like a ring and cannot sit on whole pixels.
            Switch: Switch.extend({ defaultProps: { withThumbIndicator: false } }),
            // R-749: the keyboard focus shows a tooltip too; the delays are in AppTooltips.
            Tooltip: Tooltip.extend({
              defaultProps: { events: { hover: true, focus: true, touch: false } },
            }),
          },
        }}
      >
        {ready ? children : <StartScreen />}
      </MantineProvider>
    </ThemeContext.Provider>
  )
}
