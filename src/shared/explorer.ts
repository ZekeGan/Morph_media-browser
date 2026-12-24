import { bookCover, panelCover, visibleCells } from './layouts'

export { bookCover }
import type { AssetRole, Cell, Snapshot } from './model'
import type { Notice } from './notifications'
import type { ExplorerRequest } from './requests'
import type { MetadataSourceId } from './sources'

export type BrowseMode = 'CARD' | 'TREE' | 'TABLE'

// The file list's own choices in the right panel, kept per project so they survive closing the panel or the project.
export interface MediaPrefs {
  scope?: 'current' | 'descendants'
  filter?: 'all' | 'video' | 'image' | 'audio' | 'other'
  view?: 'masonry' | 'tiles' | 'list'
  grouped?: boolean
  // R-486: one field and a direction; absent means the order the files are listed in.
  sort?: { field: 'name' | 'kind' | 'size' | 'modified'; asc: boolean }
}

export interface BrowseState {
  mode: BrowseMode
  location: string
  locations?: Partial<Record<BrowseMode, string>>
  widths: Record<string, number>
  columnOrder?: string[]
  hiddenColumns?: string[]
  treeCollapsed?: string[]
  panelWidth: number
  panelVisible?: boolean
  /** R-533: false once the user closed the panel themselves; a click on a folder then only selects it. */
  panelAuto?: boolean
  /** Legacy: settings always dock in the right panel now; kept so older saved preferences stay valid. */
  settingsDock?: boolean
  detailId?: string
  contentMode?: 'folders' | 'files'
  filePresentation?: 'tiles' | 'groups' | 'list'
  fileScope?: 'current' | 'descendants'
  // R-467: the sort keys (at most five, rows equal on all of them by name) and whether folders that only group other
  // folders come before the works (default on).
  sortKeys?: { field: string; asc: boolean }[]
  foldersFirst?: boolean
  // R-466: TREE draws each node as the folder's card (default off).
  treeCards?: boolean
  // R-565: CARD packs cards into shortest columns left-to-right when cards have different heights (default off).
  cardMasonry?: boolean
  media?: MediaPrefs
  scroll?: number
  scrolls?: Partial<Record<BrowseMode, number>>
  viewport?: { x: number; y: number; zoom: number }
}

export interface GameBoundary {
  state: 'root' | 'not-game' | 'candidate'
  engines: string[]
  evidence: string[]
  // R-457 (provisional): a confirmed ROOT that is a tool (a program), not a game: protected the same way, not shown
  // as a game.
  role?: 'tool'
}

export interface ReadingPrefs {
  mode?: 'image' | 'manga'
  page?: number
  fit?: 'height' | 'width' | 'original'
  spread?: boolean
  rtl?: boolean
  firstSingle?: boolean
  // R-256: webtoon mode (pages in one continuous column), its width in percent of the window, and whether the
  // "looks like a webtoon" suggestion was already answered for this book.
  webtoon?: boolean
  webtoonWidth?: number
  webtoonAsked?: boolean
}

// R-407 (tentative): the page a comic archive (CBZ, CBR, CB7) in the folder was left on, counted from 0, the number of
// pages it had, and when it was last read.
export interface VolumeProgress {
  page: number
  total: number
  updated: string
}

// R-282: the place in a text book (chapter, and the share of that chapter read), the share of the whole book, when
// it was last read, and the user's bookmarks.
export interface NovelProgress {
  chapter: number
  position: number
  percent: number
  updated: string
  bookmarks?: { chapter: number; position: number; label: string }[]
}

// A text book as the novel reader gets it: plain text chapters (TXT) or chapter XHTML with image addresses (EPUB).
export interface NovelBook {
  format: 'txt' | 'epub'
  // R-399: a .md file (format is still 'txt'): shown typeset, with a switch to the plain text.
  markdown?: boolean
  title: string
  // R-338: from the EPUB package (dc:creator, the cover image); a summary leaves the chapters' text out.
  author?: string
  // R-390: from dc:identifier when it is an ISBN, as digits.
  isbn?: string
  cover?: string
  encoding: string
  chapters: { title: string; text?: string; html?: string; path?: string }[]
  images?: Record<string, string>
}

export interface SubtitlePrefs {
  offset: number
  size: number
  bottom: number
  color: string
  background: string
  // R-723: 'utf-8' is told from the file ("automatic"). 'gbk' is only for now: records kept by older versions do not
  // know it, so it is saved as 'utf-8', which finds it again.
  encoding: 'utf-8' | 'big5' | 'gbk' | 'shift_jis'
}

// R-432: a track is known by its own name and language, since its number differs from video to video.
export interface SubtitleTrackPreference {
  name?: string
  language?: string
}

export const gameExtras = ['steam', 'store', 'save'] as const
export type GameExtra = (typeof gameExtras)[number]

export interface FolderDetails {
  // Set by hand; without it the kind is detected (see src/shared/kind.ts).
  kind?: import('./kind').FolderKind
  // R-340 (provisional): in "all works", this folder is one work, or a collection to look through, whatever it holds.
  // Kept as written by older versions (R-340); nothing reads or sets it any more (R-484).
  browseAs?: 'work' | 'collection'
  cellImages?: Record<string, string>
  // Game actions whose button is not shown in this folder's action row.
  hiddenActions?: string[]
  // R-315: the game page's own buttons are hidden until the eye in the game settings shows them.
  shownExtras?: GameExtra[]
  schemaVersion: 1
  boundary?: GameBoundary
  bannerAssetId?: string
  reading?: ReadingPrefs
  playback?: Record<
    string,
    { time: number; subtitle?: string; settings?: Record<string, SubtitlePrefs> }
  >
  // R-432 (provisional): the embedded subtitle track last picked in this folder; the other videos open with the track
  // of the same name, else the same language.
  subtitleTrack?: SubtitleTrackPreference
  targets?: Record<
    string,
    {
      kind: ActionKind
      path: string
      relative: boolean
      args: string[]
      application?: { path: string; relative: boolean }
      // EXE actions only (R-309, R-319): start through Locale Emulator's LEProc.exe; true is its
      // default (Japanese) profile, a GUID one of the profiles made in Locale Emulator (Simplified Chinese…).
      localeEmulator?: true | string
    }
  >
  // R-282: where each text book in the folder was left, by file name.
  novels?: Record<string, NovelProgress>
  // R-407 (tentative): where each comic archive in the folder was left, by file name. The reading settings (spread,
  // direction, webtoon…) are shared by the whole folder and stay in `reading`.
  volumes?: Record<string, VolumeProgress>
  // R-305: the save folder the user picked when it could not be worked out from the engine.
  saveFolder?: { path: string; relative: boolean }
  subtitles?: { id: string; name: string; relativePath: string }[]
}

// 'shortcut': a .lnk/.url file inside the game folder, opened through the system so its own arguments and compatibility settings apply.
// 'file': a file inside the game folder (a manual, a readme) opened with the system's default application (R-306).
export type ActionKind = 'exe' | 'folder' | 'file-app' | 'url' | 'shortcut' | 'file'

export interface ActionTemplate {
  id: string
  label: string
  kind: ActionKind
  color: string
}

// Actions that start the game (as opposed to opening a folder or a web page); the launch cell offers these.
export const launchTemplates = (project: { actionTemplates?: ActionTemplate[] }) =>
  gameActionTemplates(project).filter((t) => ['exe', 'file-app', 'shortcut'].includes(t.kind))

// The action a launch cell starts: its chosen one, else the default launch action, else the first one that can launch.
export const launchTemplate = (
  project: { actionTemplates?: ActionTemplate[] },
  actionId?: string
) => {
  const all = launchTemplates(project)
  return (
    all.find((t) => t.id === actionId) ?? all.find((t) => t.id === 'default-launch-game') ?? all[0]
  )
}

// What a launch cell starts for one folder: its action, or the first fallback action that this folder has a target for
// (some games start from an EXE, others from a shortcut). With none bound, the main action is reported so the cell
// shows it as not bound yet.
export const launchChoice = (
  project: { actionTemplates?: ActionTemplate[] },
  actionId: string | undefined,
  fallbackIds: string[] | undefined,
  targets: Record<string, { kind: string }> | undefined
) => {
  // R-409: the cell may name any game action (a folder, a page, a manual), not only one that starts the game.
  const main =
    gameActionTemplates(project).find((t) => t.id === actionId) ?? launchTemplate(project, actionId)
  const all = launchTemplates(project)
  const chain = [main, ...(fallbackIds ?? []).map((id) => all.find((t) => t.id === id))].filter(
    (t): t is ActionTemplate => !!t
  )
  return chain.find((t) => targets?.[t.id]?.kind === t.kind) ?? main
}

// R-397: what a game folder still lacks to start: 'action' when the project has no launch action at all, 'target' when
// the main launch action has nothing bound for this folder, else undefined. Does not depend on the default action's id,
// since a project may have replaced or removed it.
export const launchGap = (
  project: { actionTemplates?: ActionTemplate[] },
  targets: Record<string, { kind: string }> | undefined
): 'action' | 'target' | undefined => {
  const main = launchTemplate(project)
  if (!main) return 'action'
  return targets?.[main.id]?.kind === main.kind ? undefined : 'target'
}

export const gameActionTemplates = (project: {
  actionTemplates?: ActionTemplate[]
}): ActionTemplate[] =>
  project.actionTemplates ?? [
    { id: 'default-launch-game', label: '啟動遊戲', kind: 'exe', color: '#168c77' },
  ]

export interface MediaEntry {
  id: string
  name: string
  kind: 'image' | 'video' | 'audio' | 'subtitle' | 'folder' | 'other' | 'archive' | 'pdf' | 'text'
  size: number
  modified: number
  mime: string
  url: string
  thumb?: string
  hidden?: boolean
}

export interface ContentResult {
  entries: MediaEntry[]
  notices: string[]
  nextCursor?: string
  total?: number
  // R-494: what the whole folder holds (from every name, before all batches have come), for its kind.
  sample?: import('./kind').KindSample
}

export interface OverviewEntry extends MediaEntry {
  rowId: string
  folderName: string
  sourcePath: string
}

export interface OverviewResult {
  entries: OverviewEntry[]
  notices: string[]
  nextCursor?: string
  complete: boolean
  foldersVisited: number
  foldersTotal: number
}

export interface SearchHit {
  rowId: string
  projectId: string
  name: string
  path: string
  // Every project that holds this folder; the first is projectId/rowId.
  projects: { projectId: string; rowId: string }[]
  matched: string[]
}

export interface SearchResult {
  resolvedQuery?: string
  hits: SearchHit[]
  total: number
  fields: { key: string; type: string; projectId: string; attributeId: string }[]
  incomplete: string[]
  parsed: string
}

export interface MetadataPreview {
  provider?: MetadataSourceId
  token: string
  title: string
  source: string
  values: { key: string; type: string; value: unknown }[]
  image?: string
  // R-359: the same work on another source, offered for a separate preview (never merged into this one).
  related?: { provider: MetadataSourceId; url: string; title: string }
  // R-422: the source's pictures (screenshots, hero, logo, icon) as data addresses, in the order main keeps them;
  // the import names the ones to keep by position. n is the screenshot's number.
  images?: { role: AssetRole; n?: number; image: string }[]
  // R-449: a MusicBrainz album's versions (releases), the one merged in (absent: album data only), whether it was
  // chosen because its track count matches the folder's music files ('match'), or as the earliest official version
  // when none matched ('fallback'), and the album's own cover beside the version's.
  versions?: MetadataVersion[]
  version?: string
  versionPick?: 'match' | 'fallback' | 'chosen'
  albumImage?: string
}

// R-449: one version of an album as the version menu lists it.
export interface MetadataVersion {
  id: string
  date?: string
  country?: string
  formats?: string
  tracks?: number
  label?: string
  catalog?: string
  official: boolean
  matches?: boolean
}

export type { ExplorerRequest } from './requests'

export interface ExplorerResponse {
  overview?: OverviewResult
  snapshot?: Snapshot
  content?: ContentResult
  search?: SearchResult
  // R-417: partial = an embedded track still being read; what is here so far.
  subtitle?: { token: string; name: string; text: string; portable: boolean; partial?: boolean }
  // R-417: reading = the tracks' cues are still being read (early answer).
  embedded?: { fileId: string; tracks: EmbeddedSubtitleInfo[]; reading?: boolean }
  pictures?: EmbeddedPictures
  shortcuts?: string[]
  extras?: GameExtras
  availability?: Record<string, GameAvailability>
  novel?: NovelBook
  // By file id; a file that cannot be read has an empty entry.
  audioTags?: Record<string, import('./album').AudioTags>
  folderFacts?: Record<string, FolderFacts>
  keys?: Record<string, import('./keys').KeyStatus>
  localeEmulator?: string
  flashPlayer?: string
  videoPlayer?: string
  probe?: { kind: 'zip' | 'rar' | '7z' | 'gzip' | 'html' | 'empty' | 'media' | 'unknown' }
  preview?: MetadataPreview
  // R-418: candidates from a name search, and the sources that could not answer (with failure kinds, R-570).
  candidates?: MetadataCandidate[]
  failedSources?: MetadataSourceId[]
  failedReasons?: Partial<
    Record<MetadataSourceId, 'offline' | 'busy' | 'slow' | 'notFound' | 'restricted' | 'format'>
  >
  imagePreview?: { token: string; image: string; name: string; size: number }
  cancelled?: boolean
  notice?: Notice
}

// R-418: one search result; picking it previews its address like a pasted one.
export interface MetadataCandidate {
  provider: MetadataSourceId
  title: string
  // Year, artist or type: whatever helps tell candidates apart.
  detail?: string
  url: string
  // C-143: the source says the work is adult.
  adult?: boolean
}

// Game page extras (R-305–R-310). Paths stay in main; the window only learns what can be offered.
// R-409: whether each extra button of a game can be used now; `reason` (a sentence to translate) says why not.
export type GameAvailability = Record<GameExtra, { ok: boolean; reason?: string; site?: string }>

export interface GameExtras {
  // Steam App ID from steam_appid.txt or the folder's Steam source; steamReady is false when no Steam is installed.
  steamAppId?: string
  steamReady: boolean
  storeUrl?: string
  // R-316: the store's name for the button ("Open in Steam").
  storeSite?: string
  // Where the save folder comes from: worked out from the engine, picked by the user, worked out but not created yet
  // (no saves so far, R-384), or not known.
  save: 'engine' | 'user' | 'pending' | 'none'
  saveEngine?: string
  // Bundled tools and manuals at the top of the game folder, not yet bound as actions.
  suggestions: { name: string; role: 'config' | 'manual' }[]
  localeEmulator: boolean
  // R-319: the profiles made in Locale Emulator (LEConfig.xml next to LEProc.exe), by GUID.
  localeProfiles?: { guid: string; name: string }[]
  // R-320: whether a Flash player is set, so an .swf action can start.
  flashPlayer?: boolean
}

// R-412: one subtitle track of a video. A graphic track (PGS, VobSub) is listed but has nothing to show as text.
export interface EmbeddedSubtitleInfo {
  number: number
  language?: string
  name?: string
  format?: 'srt' | 'ass' | 'ssa' | 'vtt'
  default?: boolean
  forced?: boolean
  graphic: boolean
  // R-421: a graphic track whose pictures can be shown (VobSub).
  picture?: boolean
  // R-425: the track went past the limits and only part of it was read.
  truncated?: boolean
  cues: number
}

// R-421: a stretch of a picture track. Cues are placed in a frame of width × height and drawn with the palette
// (0xRRGGBB); data is one VobSub packet in base64, decoded by the window. The stretch covers from–until seconds
// (no until: to the end of the track); partial = the track is still being read.
export interface EmbeddedPictures {
  token: string
  name: string
  width: number
  height: number
  palette: number[]
  from: number
  until?: number
  cues: { start: number; end: number; data: string }[]
  partial?: boolean
}

export interface SubtitleProgress {
  rowId: string
  fileId: string
  fraction: number
}

export interface ExplorerApi {
  request(request: ExplorerRequest): Promise<ExplorerResponse>
  // R-412: how far the reading of a video's subtitle tracks has come (0 to 1).
  onSubtitleProgress(callback: (progress: SubtitleProgress) => void): () => void
  dropSubtitle(rowId: string, file: File): Promise<ExplorerResponse>
}

// R-438: see src-tauri/core/src/facts.rs. `duration` is missing until every track's length has been read.
export interface FolderFacts {
  audio: number
  video: number
  album?: string
  artist?: string
  year?: number
  duration?: number
}

export const defaultSubtitle = (): SubtitlePrefs => ({
  offset: 0,
  size: 24,
  bottom: 8,
  color: '#ffffff',
  background: '#000000',
  encoding: 'utf-8',
})

export const isFieldKind = (kind: string) => kind.startsWith('field-')

export const cellType = (kind: string) =>
  ({
    'field-text': 'string',
    'field-tags': 'tags',
    'field-number': 'number',
    'field-date': 'datetime',
    'field-boolean': 'boolean',
    'field-enum': 'enum',
    'field-url': 'url',
    'field-date-only': 'date',
  })[kind] ?? 'string'

// R-409, R-469: the right panel a kind shows until a layout is chosen for it, laid out by the shape of its cover: music
// a square cover on the left (5 × 4) with the album name, artist · year and tracks · length beside it; a book or a video
// a tall cover on the left (4 × 6) with the name and that kind's small components; a game a wide cover on top (12 × 6)
// with the name below. The others nothing, since the panel header already names the folder. The editor starts an empty
// one with the name and path.
const panelStyle = { textColor: '#e4e6e8', backgroundColor: 'transparent' }
const panelCell = (
  cellId: string,
  kind: Cell['kind'],
  grid: Cell['grid'],
  more: Partial<Cell> = {}
): Cell => ({
  cellId,
  kind,
  grid,
  style: panelStyle,
  ...more,
})
const info = (systemInfo: NonNullable<Cell['systemInfo']>, grid: Cell['grid']) =>
  panelCell(systemInfo, 'system-info', grid, { systemInfo })
const musicPanel = (): Cell[] => [
  panelCover('album-cover', { x: 0, y: 0, w: 5, h: 4 }),
  info('albumName', { x: 5, y: 0, w: 7, h: 1 }),
  info('albumArtist', { x: 5, y: 1, w: 4, h: 1 }),
  info('albumYear', { x: 9, y: 1, w: 3, h: 1 }),
  info('trackCount', { x: 5, y: 2, w: 4, h: 1 }),
  info('totalLength', { x: 9, y: 2, w: 3, h: 1 }),
]
const videoPanel = (): Cell[] => [
  panelCover('video-cover', { x: 0, y: 0, w: 4, h: 6 }),
  panelCell('name', 'name', { x: 4, y: 0, w: 8, h: 1 }),
  info('videoCount', { x: 4, y: 1, w: 8, h: 1 }),
]
const gamePanel = (): Cell[] => [
  { ...panelCover('game-cover', { x: 0, y: 0, w: 12, h: 6 }), imageFit: 'blur' },
  panelCell('name', 'name', { x: 0, y: 6, w: 12, h: 1 }),
]

export const builtinPanel = (project: { cells: Cell[] }, kind: string): Cell[] =>
  kind === 'book'
    ? bookTemplate(project)
    : kind === 'music'
      ? musicPanel()
      : kind === 'video'
        ? videoPanel()
        : kind === 'game'
          ? gamePanel()
          : []

// The built-in panel of a page that has listed the folder: another folder holding audio (not a video one, whose panel
// has the cover already) also shows its cover (R-294), found by the one cover rule.
export const builtinPanelFor = (
  project: { cells: Cell[] },
  kind: string,
  hasAudio: boolean
): Cell[] => {
  const cells = builtinPanel(project, kind)
  if (!hasAudio || ['music', 'book', 'video', 'game'].includes(kind)) return cells
  return [
    panelCover('album-cover', { x: 0, y: 0, w: 4, h: 4 }),
    ...cells.map((cell) => ({ ...cell, grid: { ...cell.grid, y: cell.grid.y + 4 } })),
  ]
}

export const panelEditorStart = (project: { cells: Cell[] }, kind: string): Cell[] => {
  const cells = builtinPanel(project, kind)
  return cells.length
    ? cells
    : visibleCells(project).filter((c) => ['name', 'path'].includes(c.kind))
}

// A folder of text books with one EPUB (and no pictures) shows that book's title and author under the name (R-469).
export const withBookCard = (cells: Cell[]): Cell[] => [
  ...cells.map((cell) =>
    cell.grid.x >= 4 && cell.grid.y >= 1
      ? { ...cell, grid: { ...cell.grid, y: cell.grid.y + 2 } }
      : cell
  ),
  info('bookTitle', { x: 4, y: 1, w: 8, h: 1 }),
  info('bookAuthor', { x: 4, y: 2, w: 8, h: 1 }),
]

// The template a book starts with (R-469): a tall cover on the left and, on the right, the name and the fields the
// project's cards show. 繼續閱讀 is not added: the book page has it in its own actions already.
export function bookTemplate(project: { cells: Cell[] }): Cell[] {
  let y = 1
  const fields: Cell[] = []
  for (const cell of visibleCells(project).filter((cell) => cell.kind.startsWith('field-'))) {
    if (y + cell.grid.h > 100 || fields.length >= 48) break
    fields.push({ ...cell, grid: { x: 4, y, w: 8, h: cell.grid.h } })
    y += cell.grid.h
  }
  // The card's fields keep their ids; the template's own components step aside when one is taken.
  const taken = new Set(fields.map((cell) => cell.cellId))
  const own = (id: string) => (taken.has(id) ? id + '-panel' : id)
  return [
    bookCover({ x: 0, y: 0, w: 4, h: 6 }),
    panelCell(own('name'), 'name', { x: 4, y: 0, w: 8, h: 1 }),
    ...fields,
  ]
}
