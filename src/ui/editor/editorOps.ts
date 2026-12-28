import type { Cell, CellKind } from '../../shared/model'

export const MAX_CARD_CELLS = 50
export const MAX_GRID_ROWS = 100

// R-576: pure cell-list helpers extracted from Editor.tsx for readability and unit testing.
export function duplicateCell(
  cells: readonly Cell[],
  cellId: string,
  makeId: () => string = () => crypto.randomUUID()
): { cells: Cell[]; added: Cell } | { error: 'notFound' | 'limit' | 'overflow' } {
  const cell = cells.find((c) => c.cellId === cellId)
  if (!cell) return { error: 'notFound' }
  if (cells.length >= MAX_CARD_CELLS) return { error: 'limit' }
  const y = Math.max(0, ...cells.map((c) => c.grid.y + c.grid.h))
  const copy: Cell = {
    ...structuredClone(cell),
    cellId: makeId(),
    grid: { ...cell.grid, y },
  }
  if (copy.kind === 'image') copy.attributeId = makeId()
  if (y + copy.grid.h > MAX_GRID_ROWS) return { error: 'overflow' }
  return { cells: [...cells, copy], added: copy }
}

export function removeCell(cells: readonly Cell[], cellId: string): Cell[] {
  return cells.filter((c) => c.cellId !== cellId)
}

export function buildStarterCells(
  template: 'simple' | 'fields' | 'game',
  makeId: () => string = () => crypto.randomUUID()
): Cell[] {
  const style = { textColor: '#e4e6e8', backgroundColor: 'transparent' } // fixed: the person's to change
  const cell = (kind: CellKind, y: number, h = 1): Cell => ({
    cellId: makeId(),
    kind,
    grid: { x: 0, y, w: 12, h },
    style,
  })
  return template === 'game'
    ? [
        { ...cell('image', 0, 3), imageCover: true, imageFit: 'blur' as const },
        cell('name', 3),
        cell('game-launch', 4),
      ]
    : [cell('name', 0), cell('path', 1), ...(template === 'simple' ? [cell('open-folder', 2)] : [])]
}

// Preview choices that are not a folder (row ids are hashes, so these cannot collide).
export const EXTREME = {
  longest: 'extreme:longest',
  shortest: 'extreme:shortest',
  sample: 'extreme:sample',
}
