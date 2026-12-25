// Cards of their own for each kind of work, for the store pictures: large ones for the card view (a tall book, a square
// album, a wide game and a wide video) and small ones, with and without a picture, for the tree.
import type { FolderDetails } from '../../src/shared/explorer'
import type { Cell, Project } from '../../src/shared/model'

const plain = { textColor: '#e4e6e8', backgroundColor: 'transparent' }
const quiet = { ...plain, textColor: '#a9aeb4' }
const at = (y: number, h: number, x = 0, w = 12) => ({ x, y, w, h })

const picture = (imageIndex: number, h: number): Cell => ({
  cellId: 'cover',
  kind: 'image',
  attributeId: 'demo-cover',
  imageIndex,
  imageFit: 'cover',
  imageBleed: true,
  grid: at(0, h),
  style: plain,
})
const played: Cell = {
  cellId: 'played',
  kind: 'system-info',
  systemInfo: 'playTime',
  grid: at(4, 1, 0, 7),
  style: quiet,
}
const launch: Cell = {
  cellId: 'launch',
  kind: 'game-launch',
  text: 'Launch',
  grid: at(4, 1, 7, 5),
  style: plain,
}

type Layouts = Record<'book' | 'music' | 'game' | 'video', Cell[]>

const title = (y: number, w = 12, x = 0): Cell => ({
  cellId: 'name',
  kind: 'name',
  grid: at(y, 1, x, w),
  style: { ...plain, weight: 'bold' },
})

// `cells`: the default card; its fields are used again here.
export function kindLayouts(
  cells: Cell[],
  size: 'large' | 'small'
): Pick<Project, 'layoutPresets' | 'activeLayoutId' | 'layoutRules'> {
  const again = (cellId: string, grid: Cell['grid']): Cell => ({
    ...cells.find((cell) => cell.cellId === cellId)!,
    grid,
  })
  const large: Layouts = {
    book: [
      picture(1, 7),
      title(7),
      again('tags', at(8, 1)),
      { cellId: 'read', kind: 'book-continue', grid: at(9, 1), style: plain },
    ],
    music: [
      picture(1, 5),
      title(5),
      {
        cellId: 'artist',
        kind: 'system-info',
        systemInfo: 'albumArtist',
        grid: at(6, 1),
        style: quiet,
      },
      again('score', at(7, 1)),
      {
        cellId: 'count',
        kind: 'system-info',
        systemInfo: 'trackCount',
        grid: at(8, 1, 0, 6),
        style: quiet,
      },
      {
        cellId: 'length',
        kind: 'system-info',
        systemInfo: 'totalLength',
        grid: at(8, 1, 6, 6),
        style: { ...quiet, align: 'right' },
      },
      { cellId: 'play', kind: 'album-play', grid: at(9, 1, 0, 6), style: plain },
      { cellId: 'shuffle', kind: 'album-shuffle', grid: at(9, 1, 6, 6), style: plain },
    ],
    game: [picture(4, 3), title(3), played, launch],
    video: [
      picture(1, 3),
      title(3, 7),
      { cellId: 'watch', kind: 'video-play', text: 'Play', grid: at(3, 1, 7, 5), style: plain },
    ],
  }
  const beside = (h: number): Cell => ({ ...picture(1, h), grid: at(0, h, 0, 4) })
  const small: Layouts = {
    book: [
      beside(3),
      title(0, 8, 4),
      again('tags', at(1, 1, 4, 8)),
      again('score', at(2, 1, 4, 8)),
    ],
    music: [title(0, 8), again('status', at(0, 1, 8, 4))],
    game: [title(0), { ...played, grid: at(1, 1, 0, 7) }, { ...launch, grid: at(1, 1, 7, 5) }],
    video: [beside(2), title(0, 8, 4), again('tags', at(1, 1, 4, 8))],
  }
  const layouts = size === 'large' ? large : small
  return {
    layoutPresets: [
      { id: 'default', name: 'Default', cells },
      ...Object.entries(layouts).map(([id, own]) => ({ id, name: id, cells: own })),
    ],
    activeLayoutId: 'default',
    layoutRules: {
      card: { types: { book: 'book', music: 'music', game: 'game', video: 'video' } },
    },
  }
}

export const playedGame = 'Stardust Train'

// What using a work leaves in its record: the page a book is open at, and the program a game starts.
export const recordUse = (name: string): Partial<FolderDetails> =>
  name === playedGame
    ? {
        targets: {
          'default-launch-game': { kind: 'exe', path: 'Game.exe', relative: true, args: [] },
        },
      }
    : name === 'Moonlit Garden'
      ? { reading: { page: 3 } }
      : {}
