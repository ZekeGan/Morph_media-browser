import type { MediaEntry } from '../../shared/explorer'

// R-813: the shapes of the pictures shown so far (width / height), kept while the program runs. The masonry then lays
// itself out right the first time when its folder, or this way of showing it, comes back.
const ratios = new Map<string, number>()
const LIMIT = 20000

// The address names the folder and the file; an edited picture is measured again.
export const ratioKey = (entry: MediaEntry) => `${entry.url}|${entry.size}|${entry.modified}`

export const knownRatio = (key: string) => ratios.get(key)

// The shape kept for the picture: the first one measured. Undefined: this is none.
export function learnRatio(key: string, value: number): number | undefined {
  const known = ratios.get(key)
  if (known !== undefined) return known
  if (!Number.isFinite(value) || value <= 0) return undefined
  ratios.set(key, value)
  if (ratios.size > LIMIT) ratios.delete(ratios.keys().next().value!)
  return value
}
