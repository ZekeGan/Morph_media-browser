// Made by `pnpm types:rust` from src-tauri/core/src/requests.rs; change it there, not here.
import type { BrowseState, NovelProgress, ReadingPrefs, SubtitlePrefs } from './explorer'
import type { FolderKind } from './kind'
import type { LocaleId } from './locales'
import type { Attribute, Project } from './modelTypes'
import type { StableQuery } from './query'
import type { MetadataSourceId, SearchSourceId } from './sources'
import type { ThemeId } from './themes'

type Ref = string;
type Text = string;
type Int = number;
type Uuid = string;
type SearchSource = SearchSourceId;
type PanelLine = string;
type PanelCover = string;

export type OverviewScope = "current" | "descendants";

export type MediaSortField = "name" | "kind" | "size" | "modified";

export type BatchMode = "replace" | "add" | "remove";

export type BoundaryState = "root" | "not-game" | "candidate";

export type GameExtraKind = "steam" | "store" | "save";

export type ImportMode = "fill" | "replace";

export type CleanupScope = "folder" | "private" | "tree";

export type DepthMode = "through" | "exact";

export type PackageMode = "merge" | "replace";

export type PlayOrderChoice = "stop" | "next" | "all" | "one";

export type PlayerSizeChoice = "full" | "mini" | "bar";

export type SidebarSection = "favorites" | "unclassified";

export type PanelKind = "audio" | "video";

export type SearchFolderKind = "game" | "book" | "music" | "video" | "general";

export type MediaOrder = { field: MediaSortField, asc: boolean, };

export type LocaleChoice = boolean | Uuid;

export type RevisionRow = { rowId: Ref, revision: Int, };

export type ProjectDepth = { mode: DepthMode, level: Int, };

export type ProjectInput = { name: Text, depth: ProjectDepth, scanAll?: boolean, };

export type PanelTrack = { kind: PanelKind, title: PanelLine, artist: PanelLine, album: PanelLine, cover?: PanelCover, };

export type NowPlaying = { paused: boolean, previous: boolean, next: boolean, track?: PanelTrack, };

export type LibraryRequest =
  | { "action": "snapshot" }
  | { "action": "scan", /** Only when the disk shows a change since the last scan (R-700). */ onlyChanged?: boolean, }
  | { "action": "cancelScan" }
  | { "action": "chooseRoot" }
  | { "action": "link", rootToken?: Ref, }
  | { "action": "create", input: ProjectInput, rootToken?: Ref, }
  | { "action": "saveProject", project: Project, }
  | { "action": "unlink", projectId: Ref, }
  | { "action": "removeProjectPreview", projectId: Ref, }
  | { "action": "removeProject", token: Ref, }
  | { "action": "fullRemovalPreview", projectId: Ref, }
  | { "action": "fullRemoval", token: Ref, }
  | { "action": "deleteFieldPreview", projectId: Ref, attributeId: Ref, }
  | { "action": "deleteField", token: Ref, }
  | { "action": "unifyFieldPreview", projectId: Ref, attributeId: Ref, }
  | { "action": "unifyField", token: Ref, }
  | { "action": "copyFieldValue", rowId: Ref, attributeId: Ref, }
  | { "action": "copyPath", rowId: Ref, }
  | { "action": "restoreProject", projectId: Ref, }
  | { "action": "saveFolder", rowId: Ref, revision: Int, values: Record<string, string>, }
  | { "action": "image", rowId: Ref, revision: Int, cellId?: Ref, }
  | { "action": "open", rowId: Ref, }
  | { "action": "restore", rowId: Ref, }
  | { "action": "copyIdentity", rowId: Ref, }
  | { "action": "resume", rowId: Ref, }
  | { "action": "cleanupPreview", rowId: Ref, scope: CleanupScope, }
  | { "action": "cleanup", token: Ref, restart: boolean, }
  | { "action": "createBackup" }
  | { "action": "listBackups" }
  | { "action": "deleteBackup", id: Ref, }
  | { "action": "exportBackup", id: Ref, }
  | { "action": "previewBackup", id?: Ref, }
  | { "action": "locateBackup", token: Ref, projectId: Ref, }
  | { "action": "restoreBackup", token: Ref, settings: boolean, projects: Array<Ref>, };

export type ExplorerRequest =
  | { "action": "archive", rowId: Ref, fileId: Ref, }
  | { "action": "overview", rowId: Ref, scope: OverviewScope, limit?: Int, cursor?: Ref, /** R-492: each folder's files come in this order (folders still follow one another by path). */ sort?: MediaOrder, }
  | { "action": "openExternal", url: Text, }
  | { "action": "fileProbe", rowId: Ref, fileId: Ref, }
  | { "action": "openFile", rowId: Ref, fileId: Ref, }
  | { "action": "revealFile", rowId: Ref, fileId: Ref, }
  | { "action": "search", query: Text, queryAst?: StableQuery, projectId?: Text, offset?: Int, limit?: Int, }
  | { "action": "content", rowId: Ref, limit?: Int, cursor?: Ref, /** R-492: the order the list shows; the batches come in that order. */ sort?: MediaOrder, }
  | { "action": "visit", rowId: Ref, }
  | { "action": "warmThumbnails", rowIds: Array<Ref>, }
  | { "action": "attributes", rowId: Ref, revision: Int, values: Attribute[], private: boolean, }
  | { "action": "restoreAttribute", rowId: Ref, revision: Int, attributeId: Ref, }
  | { "action": "removeSource", rowId: Ref, revision: Int, provider: Ref, }
  | { "action": "batch", rows: Array<RevisionRow>, attributeId: Ref, /** Checked against the field's type when it is written. */ value: unknown, mode: BatchMode, }
  | { "action": "reading", rowId: Ref, prefs: ReadingPrefs, }
  | { "action": "folderKind", rowId: Ref, revision: Int, kind: FolderKind | null, }
  | { "action": "folderKinds", rows: Array<RevisionRow>, kind: FolderKind | null, }
  | { "action": "playback", rowId: Ref, revision: Int, fileId: Ref, time: number, subtitle?: Text, settings?: SubtitlePrefs, }
  | { "action": "boundary", rowId: Ref, revision: Int, state: BoundaryState, /** R-457: with state root, true makes it a tool; any other change leaves the folder a game or not-game. */ tool?: boolean, }
  | { "action": "banner", rowId: Ref, revision: Int, assetId: Ref, }
  | { "action": "cellImage", rowId: Ref, revision: Int, cellId: Ref, assetId: Ref | null, }
  | { "action": "deleteImage", rowId: Ref, revision: Int, assetId: Ref, }
  | { "action": "bindTarget", rowId: Ref, revision: Int, templateId: Ref, args: Array<Text>, url?: Text, /** File name (not a path) of a shortcut inside the game folder, for 'shortcut' actions. */ shortcut?: Ref, /** EXE actions: start through Locale Emulator (R-309). */ localeEmulator?: boolean, }
  | { "action": "actionVisible", rowId: Ref, revision: Int, templateId: Ref, visible: boolean, }
  | { "action": "listShortcuts", rowId: Ref, }
  | { "action": "runTarget", rowId: Ref, templateId: Ref, }
  | { "action": "gameExtras", rowId: Ref, }
  | { "action": "gameAvailability", rowIds: Array<Ref>, }
  | { "action": "runExtra", rowId: Ref, extra: GameExtraKind, }
  | { "action": "chooseSaveFolder", rowId: Ref, revision: Int, clear?: boolean, }
  | { "action": "addSuggestion", rowId: Ref, revision: Int, name: Text, }
  | { "action": "chooseLocaleEmulator", clear?: boolean, }
  | { "action": "chooseFlashPlayer", clear?: boolean, }
  | { "action": "chooseVideoPlayer", clear?: boolean, }
  | { "action": "openExternalPlayer", rowId: Ref, fileId: Ref, time?: number, }
  | { "action": "subtitleTrack", rowId: Ref, revision: Int, name?: Text, language?: Text, }
  | { "action": "targetLocale", rowId: Ref, revision: Int, templateId: Ref, value: LocaleChoice, }
  | { "action": "targetArgs", rowId: Ref, revision: Int, templateId: Ref, args: Array<Text>, }
  | { "action": "unbindTarget", rowId: Ref, revision: Int, templateId: Ref, }
  | { "action": "keyStatus" }
  | { "action": "setKey", site: Ref, values: Record<string, string>, }
  | { "action": "clearKey", site: Ref, }
  | { "action": "testKey", site: Ref, }
  | { "action": "novel", rowId: Ref, fileId: Ref, summary?: boolean, }
  | { "action": "audioTags", rowId: Ref, fileIds: Array<Ref>, }
  | { "action": "folderFacts", rowIds: Array<Ref>, }
  | { "action": "novelProgress", rowId: Ref, fileId: Ref, progress: NovelProgress, }
  | { "action": "volumeProgress", rowId: Ref, fileId: Ref, page: Int, total: Int, prefs?: ReadingPrefs, }
  | { "action": "subtitle", rowId: Ref, fileId?: Ref, externalToken?: Ref, import?: boolean, encoding?: Text, }
  | { "action": "chooseSubtitle", rowId: Ref, }
  | { "action": "embeddedSubtitles", rowId: Ref, fileId: Ref, early?: boolean, }
  | { "action": "embeddedSubtitle", rowId: Ref, fileId: Ref, track: Int, early?: boolean, time?: number, }
  | { "action": "embeddedPictures", rowId: Ref, fileId: Ref, track: Int, early?: boolean, time?: number, }
  | { "action": "imageUrlPreview", url: Text, }
  | { "action": "imageUrlApply", rowId: Ref, revision: Int, token: Ref, cover: boolean, }
  | { "action": "metadataPreview", source: Text, provider?: MetadataSourceId, /** R-449 (MusicBrainz albums): the version to merge in (a release ID), null for album data only, absent to pick one; trackCount is the folder's music file count the pick compares with. */ release?: string | null, trackCount?: Int, }
  | { "action": "metadataSearch", query: Text, sources?: Array<SearchSource>, }
  | { "action": "metadataApply", rowId: Ref, revision: Int, token: Ref, keys: Array<Ref>, image: boolean, mode?: ImportMode, /** R-422: positions in the preview's images to keep. */ images?: Array<Int>, /** R-449: the album's own cover (MusicBrainz) becomes the folder's, instead of the version's (`image`). */ albumImage?: boolean, }
  | { "action": "rebuildIndex" };

export type WorkspaceCommand =
  | { "action": "exportPackage" }
  | { "action": "previewPackage", value: unknown, }
  | { "action": "applyPackage", token: Ref, mode: PackageMode, }
  | { "action": "restorePackage", backupId: Ref, }
  | { "action": "listBackups" }
  | { "action": "videoAudio", value: { volume: number; muted: boolean }, }
  | { "action": "playOrder", value: PlayOrderChoice, }
  | { "action": "playerSize", player: PanelKind, value: PlayerSizeChoice, }
  | { "action": "appearance", theme: ThemeId, locale: LocaleId, }
  | { "action": "sourceLanguages", value: LocaleId[], }
  | { "action": "searchSources", kind: SearchFolderKind, value: Array<SearchSource>, }
  | { "action": "createGroup", name: Text, }
  | { "action": "renameGroup", id: Ref, name: Text, }
  | { "action": "removeGroup", id: Ref, }
  | { "action": "collapseGroup", id: Ref, value: boolean, }
  | { "action": "moveProject", projectId: Ref, groupId: Ref | null, beforeId?: Ref, }
  | { "action": "reorderSections", ids: Array<Ref>, }
  | { "action": "reorderProject", projectId: Ref, sectionId: Ref, beforeId?: Ref, }
  | { "action": "favorite", projectId: Ref, value: boolean, }
  | { "action": "collapseSection", section: SidebarSection, value: boolean, }
  | { "action": "layout", sidebarWidth?: number, sidebarHidden?: boolean, }
  | { "action": "browse", projectId: Ref, value: BrowseState, };
