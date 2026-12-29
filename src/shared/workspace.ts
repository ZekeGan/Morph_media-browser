import type { BrowseState } from './explorer'
import type { FolderKind } from './kind'
import type { LocaleId } from './locales'
import type { NowPlaying, PanelKind, WorkspaceCommand } from './requests'
import type { SearchSourceId } from './sources'
import type { ThemeId } from './themes'

// What a player does when a track or video ends (R-268).
export const playOrders = ['stop', 'next', 'all', 'one'] as const
export type PlayOrder = (typeof playOrders)[number]

export const isPlayOrder = (value: unknown): value is PlayOrder =>
  playOrders.includes(value as PlayOrder)

// Seconds played in total, sessions counted, and when the last session ended (ISO time).
export interface PlayRecord {
  total: number
  count: number
  last: string
}

export interface ProjectPlacement {
  groupId: string | null
  favorite: boolean
  addedOrder: number
}

export interface WorkspacePrefs {
  schemaVersion: 1
  revision: number
  nextOrder: number
  sidebarWidth: number
  sidebarHidden: boolean
  collapsed: { favorites: boolean; recent: boolean; unclassified?: boolean }
  sections?: string[]
  projectOrder?: Record<string, string[]>
  browse?: Record<string, BrowseState>
  theme?: ThemeId
  locale?: LocaleId
  // R-381: the languages an external source's title and description are taken in, first choice first. Missing = follow the interface language.
  sourceLanguages?: LocaleId[]
  // R-424: the sources ticked for a name search, per folder kind; a kind that is missing uses the kind's defaults.
  searchSources?: Partial<Record<FolderKind, SearchSourceId[]>>
  videoAudio?: { volume: number; muted: boolean }
  playOrder?: PlayOrder
  // R-781: the size the music and the video player were last put in; anything unknown in it is ignored.
  playerSizes?: Partial<Record<PanelKind, string>>
  // Locale Emulator's LEProc.exe (R-309), chosen in a main-process dialog; only main reads it to start a game.
  localeEmulator?: string
  // R-320: the program that plays .swf games (Flash Player projector or Ruffle), chosen like LEProc.exe.
  flashPlayer?: string
  // R-431: the program videos open in from the player's "open in external player" button; missing = the system default.
  videoPlayer?: string
  // Play time of games started from M:orph (R-308), by folder identity. Local only, never in portable records.
  playtime?: Record<string, PlayRecord>
  groups: { id: string; name: string; collapsed: boolean }[]
  projects: Record<string, ProjectPlacement>
}

export interface SettingsPackage {
  kind: 'media-viewer.settings'
  schemaVersion: 1
  exportedAt: string
  prefs: Partial<WorkspacePrefs>
}

export interface SettingsImportPreview {
  token: string
  changes: { field: string; current: unknown; incoming: unknown }[]
}

export interface WorkspaceState {
  prefs: WorkspacePrefs
  error?: string
  settingsPackage?: SettingsPackage
  importPreview?: SettingsImportPreview
  backupId?: string
  backups?: { id: string; createdAt: string }[]
  cancelled?: boolean
}

export type { WorkspaceCommand } from './requests'

export type WindowAction = 'state' | 'minimize' | 'toggleMaximize' | 'close'

export interface WindowState {
  maximized: boolean
  visible?: boolean
}

export interface FolderNavigation {
  delta: -1 | 1
  x: number
  y: number
}

export type MediaKey = 'play' | 'pause' | 'previous' | 'next'

export interface DesktopApi {
  workspace(): Promise<WorkspaceState>
  updateWorkspace(command: WorkspaceCommand): Promise<WorkspaceState>
  windowAction(action: WindowAction): Promise<WindowState>
  onWindowState(callback: (state: WindowState) => void): () => void
  // R-618: the window was closed during a scan and every request has ended; close once the page is idle.
  onCloseWhenIdle(callback: () => void): () => void
  onFolderNavigation(callback: (navigation: FolderNavigation) => void): () => void
  // R-634: nudges WebView2 memory target level around heavy media viewers (Windows only; no-op in unit tests).
  memoryLevel?(mode: 'normal' | 'low'): void
  // R-707: what the playback queue plays, for Windows' media panel (null: nothing), and the media keys pressed there,
  // on a keyboard or on headphones.
  nowPlaying?(playing: NowPlaying | null): Promise<void>
  onMediaKey?(callback: (key: MediaKey) => void): () => void
  // R-690: a failure of the page for the error log; and that log in Explorer (false: nothing written yet).
  noteError?(message: string): void
  showErrorLog?(): Promise<boolean>
  // R-696: the newest published version, asked of GitHub; and the page with the downloads, in the browser.
  checkUpdate?(): Promise<{ latest: string; newer: boolean }>
  openReleasesPage?(): Promise<void>
}

export const defaultWorkspace = (): WorkspacePrefs => ({
  schemaVersion: 1,
  revision: 0,
  nextOrder: 1,
  sidebarWidth: 240,
  sidebarHidden: false,
  collapsed: { favorites: false, recent: false, unclassified: false },
  sections: ['favorites', 'unclassified'],
  projectOrder: {},
  groups: [],
  projects: {},
})

export function sectionIds(prefs: WorkspacePrefs) {
  const all = ['favorites', ...prefs.groups.map((g) => g.id), 'unclassified']
  return [
    ...(prefs.sections ?? []).filter((id) => all.includes(id)),
    ...all.filter((id) => !prefs.sections?.includes(id)),
  ]
}

// Whether a project lies above (-1) or below (1) another one in the sidebar; 0 when that cannot be told. A favorite is
// listed twice, so a section that holds both comes first.
export function projectStep(ids: string[], prefs: WorkspacePrefs, from: string, to: string) {
  const sections = sectionIds(prefs).map((section) => sectionProjects(ids, prefs, section))
  const list = sections.find((all) => all.includes(from) && all.includes(to)) ?? sections.flat()
  if (!list.includes(from) || !list.includes(to)) return 0
  return Math.sign(list.indexOf(to) - list.indexOf(from))
}

export function sectionProjects(ids: string[], prefs: WorkspacePrefs, section: string) {
  const order = prefs.projectOrder?.[section] ?? []
  return ids
    .filter(
      (id) =>
        prefs.projects[id] &&
        (section === 'favorites'
          ? prefs.projects[id].favorite
          : section === 'unclassified'
            ? !prefs.projects[id].groupId
            : prefs.projects[id].groupId === section)
    )
    .sort(
      (a, b) =>
        (order.indexOf(a) < 0 ? Infinity : order.indexOf(a)) -
          (order.indexOf(b) < 0 ? Infinity : order.indexOf(b)) ||
        prefs.projects[a].addedOrder - prefs.projects[b].addedOrder ||
        a.localeCompare(b)
    )
}
