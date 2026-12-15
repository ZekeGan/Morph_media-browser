import type { LocaleId } from '../../shared/locales'

import { catalog } from './catalog'

// Node/test synchronous loader. In Vite renderer builds, electron.vite.config.ts swaps this module for a lazy
// per-locale virtual loader so only the active language chunk is fetched at runtime (R-584).
export const getLocaleTable = (locale: LocaleId): Record<string, string> | undefined =>
  catalog[locale]

export const loadLocaleTable = async (locale: LocaleId): Promise<Record<string, string>> =>
  catalog[locale]
