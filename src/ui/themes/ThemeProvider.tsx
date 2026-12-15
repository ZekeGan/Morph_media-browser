import { MantineProvider, Menu, Modal, Popover } from '@mantine/core'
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

import { setLocale, useLocale } from '../i18n'
import { StartScreen } from '../shell/StartScreen'

export const themes = [
  {
    id: 'dark',
    name: '深色經典',
    scheme: 'dark',
    accent: 'teal',
  },
  {
    id: 'glass',
    name: '霧白玻璃',
    scheme: 'light',
    accent: 'blue',
  },
  {
    id: 'paper',
    name: '暖紙墨橘',
    scheme: 'light',
    accent: 'orange',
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
        theme={{
          primaryColor: definition.accent,
          defaultRadius: theme === 'paper' ? 'xs' : 'md',
          fontFamily: "system-ui, 'Microsoft JhengHei', sans-serif",
          respectReducedMotion: true,
          components: {
            Modal: Modal.extend({
              defaultProps: { transitionProps: { transition: 'pop', duration: 150 } },
            }),
            Menu: Menu.extend({
              defaultProps: { transitionProps: { transition: 'pop', duration: 120 } },
            }),
            Popover: Popover.extend({
              defaultProps: { transitionProps: { transition: 'pop', duration: 120 } },
            }),
          },
        }}
      >
        {ready ? children : <StartScreen />}
      </MantineProvider>
    </ThemeContext.Provider>
  )
}
