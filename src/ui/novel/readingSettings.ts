// R-282: the novel reader. Reading settings are this computer's (they suit the screen and the reader, not the book);
// the place in each book is kept in the folder record with the other reading records.
export type Settings = {
  vertical: boolean
  paged: boolean
  font: 'serif' | 'sans'
  size: number
  lineHeight: number
  margin: number
  chars: number
  theme: 'paper' | 'light' | 'dark'
}

const defaults: Settings = {
  vertical: false,
  paged: true,
  font: 'serif',
  size: 18,
  lineHeight: 1.8,
  margin: 6,
  chars: 0,
  theme: 'paper',
}

export const settingsKey = 'morph.novel.settings'

export function loadSettings(): Settings {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(settingsKey) ?? '{}') }
  } catch {
    return defaults
  }
}
