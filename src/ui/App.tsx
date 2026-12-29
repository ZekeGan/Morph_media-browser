// Top-level application coordinator: owns the library snapshot, unsaved-draft guards, serialized
// library/explorer IPC requests, browse/editor view switching, and application-level dialogs.
import { Alert, Button, Checkbox, Group, Modal, Stack } from '@mantine/core'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import {
  type ExplorerRequest,
  type ExplorerResponse,
  panelEditorStart,
  type ReadingPrefs,
} from '../shared/explorer'
import { type FolderKind, isFolderKind } from '../shared/kind'
import { editLayoutRules } from '../shared/layoutRules'
import {
  addPreset,
  cardPresets,
  fromPanelEditor,
  panelEditorProject,
  presetDraft,
  saveCardPreset,
  selectPreset,
  syncPresetDraft,
  visibleCells,
} from '../shared/layouts'
import type { CleanupPreview, Project, Request, Response, Snapshot } from '../shared/model'
import type { Notice } from '../shared/notifications'

import { BrowseEntry, loadBrowseWorkspace } from './browse/BrowseEntry'
import type { CardLayoutTarget } from './browse/BrowseToolbar'
import { RefreshContext } from './browse/refresh'
import { ConfirmBar } from './common/ConfirmBar'
import { KeepLast, loadableDialog } from './common/DialogSlot'
import { loadable } from './common/loadable'
import { isGlobalTask, useSteadyLoading } from './common/loadingFeedback'
import { useIdleTrim } from './common/memoryTrim'
import { travelPage, type Way } from './common/pageTravel'
import { consume } from './common/readerInput'
import { isHelpOpen, isShortcut, overlayShown, type ShortcutChapter } from './common/shortcuts'
import { usePlayback } from './media/Playback'
import { describeError } from './notices/errors'
import { Toasts } from './notices/Toasts'
import { DesktopShell } from './shell/DesktopShell'
import { pendingCount, problemCount } from './storage/problemCounts'
import { DisplaySaves, type DisplaySettings } from './displaySaves'
import { t as tr, useLocale } from './i18n'
import { useCreateProject } from './useCreateProject'
import { useDrafts } from './useDrafts'
import { useSnapshot } from './useSnapshot'

// R-503 / R-665: load heavy editors, workspace browser, settings, and dialogs on first open, not at startup.
const Editor = loadable(async () => (await import('./editor/Editor')).Editor)
const ApplicationSettings = loadableDialog(
  async () => (await import('./settings/ApplicationSettings')).ApplicationSettings
)
const ShortcutsWindow = loadableDialog(
  async () => (await import('./shell/ShortcutsWindow')).ShortcutsWindow
)
const ProjectSettings = loadable(
  async () => (await import('./settings/ProjectSettings')).ProjectSettings
)
const CreateProjectDialog = loadableDialog(
  async () => (await import('./shell/CreateProjectDialog')).CreateProjectDialog
)
const ProblemsDialog = loadableDialog(
  async () => (await import('./storage/ProblemsDialog')).ProblemsDialog
)

type LibraryRequestFn = (request: Request) => Promise<Response | undefined>

interface EditorSession {
  category?: string
  // R-363: the template to open first (one folder's own); saving it leaves the project default alone.
  preset?: string
  // R-460: the folder the editor was opened for, used as its first preview.
  previewRowId?: string
  // R-603: creating a new card layout from the toolbar popover; saving assigns it to this target automatically.
  createFor?: CardLayoutTarget
  createId?: string
  createName?: string
}

interface AppSettingsStart {
  tab: string
  site?: string
}

export function App() {
  useIdleTrim()
  useLocale()

  const {
    snapshot,
    takeSnapshot: showSnapshot,
    takeLater,
    takeProgress,
    patchReading,
  } = useSnapshot()
  // R-811: knows the newest projects before they are drawn, and keeps requests and background saves apart.
  const [displaySaves] = useState(() => new DisplaySaves())
  const takeSnapshot = useCallback(
    (next: Snapshot) => {
      displaySaves.noteSnapshot(next)
      showSnapshot(next)
    },
    [displaySaves, showSnapshot]
  )
  const [selectedProjectId, setSelectedProjectId] = useState('')
  const [selectedRowId, setSelectedRowId] = useState<string>()
  const [isBusy, setIsBusy] = useState(false)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const busyRef = useRef(false)
  const scanActiveRef = useRef(false)
  scanActiveRef.current = snapshot.progress.active
  const [notice, setNoticeState] = useState<Notice>()
  const [noticeVersion, setNoticeVersion] = useState(0)

  const [toolbarTarget, setToolbarTarget] = useState<HTMLDivElement | null>(null)
  const [refreshNonce, setRefreshNonce] = useState(0)
  const [hasBrowseOverlay, setHasBrowseOverlay] = useState(false)
  const [hasShellOverlay, setHasShellOverlay] = useState(false)

  const [isAppSettingsOpen, setIsAppSettingsOpen] = useState(false)
  const [appSettingsStart, setAppSettingsStart] = useState<AppSettingsStart>()
  // R-712: the shortcuts window and the chapter it opens on; kept after closing for its closing animation.
  const [shortcutsStart, setShortcutsStart] = useState<ShortcutChapter>()
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [projectSettingsDraft, setProjectSettingsDraft] = useState<Project>()
  const [editorSession, setEditorSession] = useState<EditorSession | null>(null)
  // R-459: the project whose browser should resume where it was after closing the layout editor.
  const [resumeProjectId, setResumeProjectId] = useState<string>()
  const [problemsView, setProblemsView] = useState<'all' | 'pending' | null>(null)
  const isProblemsOpen = problemsView !== null
  const [cleanupPreview, setCleanupPreview] = useState<CleanupPreview>()
  // The project whose repair from a backup waits for a second press (R-758).
  const [projectToRestore, setProjectToRestore] = useState('')
  const [shouldRestartAfterCleanup, setShouldRestartAfterCleanup] = useState(false)

  const setNotice = useCallback((value: Notice | undefined) => {
    setNoticeState(value)
    setNoticeVersion((version) => version + 1)
  }, [])
  const dismissNotice = useCallback(() => setNoticeState(undefined), [])
  const notifyError = useCallback(
    (message: string) => setNotice({ level: 'error', ...describeError(message) }),
    [setNotice]
  )

  const createProject = useCreateProject(notifyError)
  const isCreateDialogOpen = createProject.opened
  const setIsCreateDialogOpen = createProject.setOpened

  // Async failures nobody caught used to vanish silently; surface them instead.
  useEffect(() => {
    const onRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason instanceof Error ? event.reason.message : String(event.reason)
      if (/AbortError|aborted|interrupted/i.test(reason + String(event.reason?.name))) return
      event.preventDefault()
      window.desktop?.noteError?.(String(event.reason?.stack ?? reason))
      notifyError(reason)
    }
    window.addEventListener('unhandledrejection', onRejection)
    return () => window.removeEventListener('unhandledrejection', onRejection)
  }, [notifyError])

  // R-666: pull the completed snapshot when a background startup scan finishes without blocking the UI.
  // Forward any one-shot notice (e.g. startup recovery rollback) in case this wins the race against initial snapshot.
  const refreshSnapshot = useCallback(async () => {
    try {
      const result = await window.media.request({ action: 'snapshot' })
      takeSnapshot(result.snapshot)
      if (result.notice) setNotice(result.notice)
    } catch {
      // Non-fatal background refresh; explicit user actions surface errors.
    }
  }, [takeSnapshot, setNotice])
  // R-806: a scan ended while a request was under way. The answer to that brings what the scan found; asking beside it
  // would have the backend send the whole collection twice.
  const scanEndedRef = useRef(false)

  const requestLibrary: LibraryRequestFn = useCallback(
    async (request) => {
      if (busyRef.current && request.action !== 'cancelScan') return
      const ownBusy = request.action !== 'cancelScan'
      if (ownBusy) {
        busyRef.current = true
        setIsBusy(true)
        setBusyAction(request.action)
      }
      try {
        const result = await (request.action === 'cancelScan'
          ? window.media.request(request)
          : displaySaves.runInTurn(() =>
              window.media.request(
                request.action === 'saveProject'
                  ? { ...request, project: displaySaves.rebase(request.project) }
                  : request
              )
            ))
        takeSnapshot(result.snapshot)
        if (!result.snapshot.progress.active) scanEndedRef.current = false
        if (!['snapshot', 'scan'].includes(request.action)) setNotice(undefined)
        if (result.notice) setNotice(result.notice)
        if (result.preview?.scope === 'all') {
          setCleanupPreview(result.preview)
          setShouldRestartAfterCleanup(false)
        }
        return result
      } catch (error) {
        notifyError(String(error))
      } finally {
        if (ownBusy) {
          busyRef.current = false
          setIsBusy(false)
          setBusyAction(null)
          if (scanEndedRef.current) {
            scanEndedRef.current = false
            void refreshSnapshot()
          }
        }
      }
    },
    [displaySaves, notifyError, setNotice, takeSnapshot, refreshSnapshot]
  )

  // R-811: how the cards are shown is saved in the background: the app is not busy meanwhile, and what the save brings
  // back is taken in when the window is idle. Requests made meanwhile wait for it, so none is refused for its number.
  const saveDisplay = async (projectId: string, settings: DisplaySettings) => {
    try {
      const saved = await displaySaves.save(projectId, settings, (request) =>
        window.media.request(request)
      )
      if (saved) takeLater(saved)
      return true
    } catch (error) {
      notifyError(String(error))
      return false
    }
  }
  const waitingDisplay = useCallback(
    (projectId: string) => displaySaves.waitingFor(projectId),
    [displaySaves]
  )
  // Project settings opened while such a save was under way go on from its number.
  useEffect(() => {
    setProjectSettingsDraft((draft) => draft && displaySaves.rebase(draft))
  }, [displaySaves, snapshot.projects])

  // R-618: the window was closed during a scan; close it once this page's own request has ended too, so the
  // unsaved-changes guard still sees the real state.
  const closeWhenIdleRef = useRef(false)
  const closeIfIdle = useCallback(() => {
    if (!closeWhenIdleRef.current || busyRef.current) return
    // Asked once: keeping the window for unsaved changes must not close it after a later request.
    closeWhenIdleRef.current = false
    void window.desktop.windowAction('close')
  }, [])
  useEffect(
    () =>
      window.desktop.onCloseWhenIdle(() => {
        closeWhenIdleRef.current = true
        closeIfIdle()
      }),
    [closeIfIdle]
  )
  useEffect(() => {
    if (!isBusy) closeIfIdle()
  }, [isBusy, closeIfIdle])

  // R-680: the top bar is only for work on the whole library or many folders, scans included; anything smaller is
  // shown by the button or panel that started it.
  const showGlobalTask = useSteadyLoading(snapshot.progress.active || isGlobalTask(busyAction))

  const globalTaskMessage = (() => {
    if (snapshot.progress.active) return tr('正在掃描資料夾…')
    switch (busyAction) {
      case 'createBackup':
        return tr('正在建立備份…')
      case 'restoreBackup':
        return tr('正在還原備份…')
      case 'cleanup':
        return tr('正在清理資料夾…')
      case 'removeProject':
      case 'fullRemoval':
        return tr('正在移除專案資訊…')
      case 'folderKinds':
        return tr('正在變更類型…')
      default:
        return tr('正在處理…')
    }
  })()

  useEffect(() => {
    const unlisten = window.media.onProgress((progress) => {
      takeProgress(progress)
      if (progress.active) return
      if (busyRef.current) scanEndedRef.current = true
      else void refreshSnapshot()
    })
    void requestLibrary({ action: 'snapshot' })
    return unlisten
  }, [requestLibrary, refreshSnapshot, takeProgress])

  // R-665: warm BrowseWorkspace after the home screen paints so opening a project stays instant.
  useEffect(() => {
    const warm = () => void loadBrowseWorkspace()
    if (typeof requestIdleCallback === 'function') {
      const id = requestIdleCallback(warm, { timeout: 2000 })
      return () => cancelIdleCallback(id)
    }
    const timer = setTimeout(warm, 500)
    return () => clearTimeout(timer)
  }, [])

  useEffect(() => {
    if (
      selectedProjectId &&
      !snapshot.projects.some((link) => link.projectId === selectedProjectId)
    ) {
      setSelectedProjectId('')
    }
  }, [snapshot.projects, selectedProjectId])

  // Other parts of the window can open the settings on a tab, e.g. the website keys from a source preview (R-285).
  useEffect(() => {
    const openAppSettings = (event: Event) => {
      const detail = (event as CustomEvent<AppSettingsStart>).detail
      setAppSettingsStart(detail)
      setIsAppSettingsOpen(true)
    }
    window.addEventListener('morph:open-settings', openAppSettings)
    return () => window.removeEventListener('morph:open-settings', openAppSettings)
  }, [])

  useEffect(() => {
    const show = (chapter?: ShortcutChapter) => {
      setShortcutsStart(
        chapter ??
          (overlayShown('.reader,.document-viewer')
            ? 'read'
            : overlayShown('.media-viewer-shell')
              ? 'play'
              : document.querySelector('.editor-page')
                ? 'edit'
                : 'browse')
      )
      setShortcutsOpen(true)
      // A video that fills the screen would cover the window.
      const filling = document.fullscreenElement
      if (filling && filling !== document.documentElement) void document.exitFullscreen()
    }
    const opened = (event: Event) => show((event as CustomEvent<ShortcutChapter>).detail)
    const press = (event: KeyboardEvent) => {
      if (event.isComposing || isHelpOpen() || !isShortcut(event, 'app.help')) return
      consume(event)
      if (!event.repeat) show()
    }
    window.addEventListener('morph:open-shortcuts', opened)
    window.addEventListener('keydown', press, true)
    return () => {
      window.removeEventListener('morph:open-shortcuts', opened)
      window.removeEventListener('keydown', press, true)
    }
  }, [])

  const playback = usePlayback()
  useEffect(() => {
    playback?.reconcile(snapshot.projects.map((link) => link.projectId))
  }, [snapshot.projects])

  const selectedLink = snapshot.projects.find((link) => link.projectId === selectedProjectId)
  const selectedProject = selectedLink?.project
  const isEditorOpen = editorSession !== null
  const savedProjectForDraft = projectSettingsDraft
    ? snapshot.projects.find((link) => link.projectId === projectSettingsDraft.projectId)
    : undefined
  const isProjectSettingsDirty =
    !!projectSettingsDraft &&
    JSON.stringify(projectSettingsDraft) !== JSON.stringify(savedProjectForDraft?.project)

  const {
    detailDirty,
    setDetailDirty,
    setEditorDirty,
    setShellDirty,
    setAppearanceDirty,
    unsaved,
    confirmLeave,
  } = useDrafts({
    settingsDirty: isProjectSettingsDirty,
    creating: isCreateDialogOpen,
    busy: busyRef,
  })

  const hasBlockingModal =
    isCreateDialogOpen ||
    isAppSettingsOpen ||
    !!projectSettingsDraft ||
    isEditorOpen ||
    detailDirty ||
    !!cleanupPreview ||
    isProblemsOpen ||
    hasShellOverlay ||
    hasBrowseOverlay

  // Coming back to the window rescans when something changed on the disk (R-700). After one of the app's own questions (window.confirm) WebView2 reports the focus
  // lost and back within a millisecond; nobody leaves the window that briefly, so that is not coming back.
  const leftWindowAt = useRef(-Infinity)
  useEffect(() => {
    const onWindowBlur = () => {
      leftWindowAt.current = performance.now()
    }
    const onWindowFocus = () => {
      if (performance.now() - leftWindowAt.current < 100) return
      if (
        selectedProjectId &&
        !hasBlockingModal &&
        !busyRef.current &&
        !scanActiveRef.current &&
        !document.querySelector(
          '.mantine-Modal-content,.mantine-Drawer-content,.reader,.media-viewer-shell,.document-viewer'
        )
      ) {
        void requestLibrary({ action: 'scan', onlyChanged: true })
      }
    }
    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('focus', onWindowFocus)
    return () => {
      window.removeEventListener('blur', onWindowBlur)
      window.removeEventListener('focus', onWindowFocus)
    }
  }, [hasBlockingModal, selectedProjectId, requestLibrary])

  const closeActiveEditors = (keepSelection = false) => {
    setEditorSession(null)
    if (!keepSelection) setSelectedRowId(undefined)
    setProjectSettingsDraft(undefined)
    setIsAppSettingsOpen(false)
  }

  const projectStepRef = useRef<(from: string, to: string) => number>(() => 0)
  const wayTo = (projectId: string): Way | undefined => {
    if (projectId === selectedProjectId) return undefined
    if (!projectId) return 'home'
    if (!selectedProjectId) return 'open'
    const step = projectStepRef.current(selectedProjectId, projectId)
    return step ? (step < 0 ? 'up' : 'down') : undefined
  }

  const openProject = (projectId: string, rowId?: string, confirmed = false) => {
    if (!confirmed && !confirmLeave()) return false
    travelPage(wayTo(projectId), () => {
      closeActiveEditors()
      setIsCreateDialogOpen(false)
      setSelectedProjectId(projectId)
      if (rowId !== undefined || projectId !== selectedProjectId) setSelectedRowId(rowId)
    })
    return true
  }

  const beginCreateProject = () => {
    if (confirmLeave()) {
      // R-563: opening the Add Project dialog should not clear the active detail selection / close the right panel.
      closeActiveEditors(true)
      createProject.begin()
    }
  }

  const projectRows = useMemo(
    () => snapshot.rows.filter((row) => row.projectId === selectedProjectId),
    [snapshot.rows, selectedProjectId]
  )

  // R-501: kept between renders, so the browse view's folder kinds (which every card reads) are not rebuilt.
  const projectStructure = useMemo(
    () =>
      (snapshot.structure ?? snapshot.rows).filter((row) => row.projectId === selectedProjectId),
    [snapshot.structure, snapshot.rows, selectedProjectId]
  )

  // Folders that more than one linked project shows; only these need the shared / this-project switch.
  const sharedFolders = useMemo(() => {
    const owners = new Map<string, Set<string>>()
    for (const row of snapshot.rows) {
      const folderId = row.record?.folderId
      if (folderId) owners.set(folderId, (owners.get(folderId) ?? new Set()).add(row.projectId))
    }
    return new Set([...owners].filter(([, set]) => set.size > 1).map(([folderId]) => folderId))
  }, [snapshot.rows])

  const selectDetailRow = (rowId: string) => {
    setSelectedRowId(rowId)
    return true
  }
  const closeDetailRow = () => setSelectedRowId(undefined)

  // The last manga reading place sent for each row (see requestExplorer).
  const latestReading = useRef(new Map<string, ReadingPrefs>())
  const requestExplorer = async (
    request: ExplorerRequest
  ): Promise<ExplorerResponse | undefined> => {
    // Preserve reader preferences even while another setting is saving.
    // Reading places (manga pages, novel positions) are saved even while something else runs.
    const isReadingProgress =
      request.action === 'reading' ||
      request.action === 'novelProgress' ||
      request.action === 'volumeProgress'
    if (busyRef.current && !isReadingProgress) return
    // Only a novel's place, saved while scrolling, waits for idle; the manga reading settings and volume places are
    // followed by requests that send the record's revision, so their snapshot is taken in at once.
    const deferSnapshot = request.action === 'novelProgress'
    // R-448: a reading place is saved in the background while the reader goes on: it does not mark the app busy
    // (that redrew the whole window at every chapter crossed), and the snapshot it brings back is taken in when the
    // window is idle (newer ones only).
    const ownBusy = !isReadingProgress && !busyRef.current
    if (ownBusy) {
      busyRef.current = true
      setIsBusy(true)
      setBusyAction(request.action)
    }
    if (request.action === 'reading') {
      latestReading.current.set(request.rowId, request.prefs)
      patchReading(request.rowId, request.prefs)
    }
    try {
      const result = await (isReadingProgress
        ? window.explorer.request(request)
        : displaySaves.runInTurn(() => window.explorer.request(request)))
      const nextSnapshot = result.snapshot
      if (nextSnapshot) {
        if (deferSnapshot) {
          displaySaves.noteSnapshot(nextSnapshot)
          takeLater(nextSnapshot)
        } else takeSnapshot(nextSnapshot)
      }
      // R-648: the answer to an earlier save must not bring the older place back while a newer one is on its way.
      if (request.action === 'reading') {
        const latest = latestReading.current.get(request.rowId)
        if (latest && latest !== request.prefs) patchReading(request.rowId, latest)
      }
      if (result.notice) setNotice(result.notice)
      return result
    } catch (error) {
      notifyError(String(error))
    } finally {
      if (ownBusy) {
        busyRef.current = false
        setIsBusy(false)
        setBusyAction(null)
      }
    }
  }

  // R-409: the panel editor works on the right-panel layouts of one kind.
  const panelEditorKind: FolderKind | undefined = isFolderKind(editorSession?.category)
    ? editorSession.category
    : undefined
  const buildPanelEditorProject = (project: Project) =>
    panelEditorProject(
      project,
      panelEditorKind!,
      panelEditorStart(project, panelEditorKind!),
      editorSession?.preset
    )

  const isEditingNonDefaultCardPreset =
    !panelEditorKind &&
    !!editorSession?.preset &&
    editorSession.preset !== selectedProject?.activeLayoutId &&
    !!selectedProject?.layoutPresets?.some((preset) => preset.id === editorSession.preset)

  const createPresetName = (project: Project, target: CardLayoutTarget) => {
    const kindLabels: Record<FolderKind, string> = {
      game: '遊戲',
      book: '書籍',
      music: '音樂',
      video: '影片',
      general: '一般',
    }
    const base = 'kind' in target ? tr('{0}版面', tr(kindLabels[target.kind])) : tr('卡片版面')
    const taken = new Set(cardPresets(project).map((p) => p.name.toLocaleLowerCase()))
    if (!taken.has(base.toLocaleLowerCase())) return base
    for (let n = 2; n < 100; n++) {
      const candidate = `${base} ${n}`
      if (!taken.has(candidate.toLocaleLowerCase())) return candidate
    }
    return `${base} ${Date.now()}`
  }

  // R-603: editing card layouts never silently changes the project's default layout unless the default preset was deleted;
  // when creating a new layout for a specific kind or default from the toolbar popover, assign it automatically on save.
  const applyCardLayoutSave = (draft: Project): Project => {
    const synced = syncPresetDraft(draft)
    // Kept for every save of this session: the editor's own draft does not know what its new layout was made for.
    const createdId = editorSession?.createId ?? editorSession?.preset
    const createdExists =
      !!createdId && !!synced.layoutPresets?.some((preset) => preset.id === createdId)
    if (editorSession?.createFor && createdExists) {
      if ('default' in editorSession.createFor) {
        const created = synced.layoutPresets!.find((preset) => preset.id === createdId)!
        return { ...synced, activeLayoutId: created.id, cells: structuredClone(created.cells) }
      }
      const originalId = selectedProject?.activeLayoutId
      const original = originalId
        ? synced.layoutPresets?.find((preset) => preset.id === originalId)
        : undefined
      const base = original
        ? { ...synced, activeLayoutId: original.id, cells: structuredClone(original.cells) }
        : synced
      const targetKind = editorSession.createFor.kind
      return editLayoutRules(base, (rules) => {
        rules.card.types = { ...rules.card.types, [targetKind]: createdId }
      })
    }
    const originalId = selectedProject?.activeLayoutId
    const original = originalId
      ? synced.layoutPresets?.find((preset) => preset.id === originalId)
      : undefined
    return !panelEditorKind && original
      ? { ...synced, activeLayoutId: original.id, cells: structuredClone(original.cells) }
      : synced
  }

  const saveEditedLayout = async (
    draft: Project,
    preset?: { name: string; asNew: boolean }
  ): Promise<Project | undefined> => {
    try {
      const nextProject = panelEditorKind
        ? fromPanelEditor(selectedProject!, draft, panelEditorKind, !!editorSession?.preset)
        : draft.layoutPresets
          ? applyCardLayoutSave(draft)
          : saveCardPreset(
              draft,
              preset ?? { name: tr('預設版面'), asNew: false },
              () => crypto.randomUUID(),
              selectedProject!
            )
      const result = await requestLibrary({ action: 'saveProject', project: nextProject })
      const saved = result?.snapshot.projects.find(
        (ref) => ref.projectId === nextProject.projectId
      )?.project
      if (saved && editorSession?.createId) {
        setEditorSession((current) =>
          current
            ? {
                ...current,
                preset: current.createId,
                createId: undefined,
                createName: undefined,
              }
            : current
        )
      }
      return saved
    } catch (error) {
      notifyError(String(error))
      return undefined
    }
  }

  return (
    <>
      {showGlobalTask && (
        <div className="app-busy-bar" role="progressbar" aria-label={globalTaskMessage} />
      )}
      <Toasts
        notice={notice}
        version={noticeVersion}
        close={dismissNotice}
        progress={
          showGlobalTask && snapshot.progress.active ? (
            <>
              {tr('掃描 ') +
                snapshot.progress.visited +
                tr(' 筆 · 已建立 ') +
                snapshot.progress.created +
                tr(' 筆')}
              <Button
                size="compact-xs"
                variant="subtle"
                onClick={() => void requestLibrary({ action: 'cancelScan' })}
              >
                {tr('取消掃描')}
              </Button>
            </>
          ) : null
        }
      />
      <RefreshContext.Provider value={refreshNonce}>
        <DesktopShell
          toolbarRef={setToolbarTarget}
          editorOpen={isEditorOpen}
          projects={snapshot.projects}
          rows={snapshot.rows}
          selected={selectedProjectId}
          busy={isBusy}
          dirty={unsaved}
          onSelect={openProject}
          stepRef={projectStepRef}
          onCreate={() => beginCreateProject()}
          onSettings={() => {
            if (!confirmLeave()) return
            setAppSettingsStart(undefined)
            setIsAppSettingsOpen(true)
          }}
          onRefresh={() => {
            if (isEditorOpen) return
            setRefreshNonce((value) => value + 1)
            void requestLibrary({ action: 'scan' })
          }}
          onProjectSettings={(projectId) => {
            if (confirmLeave()) {
              const found = snapshot.projects.find((link) => link.projectId === projectId)?.project
              if (found) setProjectSettingsDraft(structuredClone(found))
            }
          }}
          onProblems={(focus) => setProblemsView(focus ?? 'all')}
          problemCount={problemCount(snapshot)}
          pendingCount={pendingCount(snapshot)}
          onOverlay={setHasShellOverlay}
          onDirty={setShellDirty}
          onSnapshot={takeSnapshot}
          status={
            snapshot.progress.active
              ? tr(
                  '{0} 個資料夾 · 新增 {1} · 問題 {2}',
                  snapshot.progress.visited,
                  snapshot.progress.created,
                  snapshot.progress.errors
                )
              : isBusy
                ? showGlobalTask && isGlobalTask(busyAction)
                  ? globalTaskMessage
                  : tr('處理中…')
                : unsaved
                  ? tr('尚未保存')
                  : tr('就緒')
          }
          banner={null}
        >
          {isEditorOpen && selectedProject ? (
            <Editor
              key={`${selectedProject.projectId}:${editorSession.category ?? 'card'}:${editorSession.createId ?? editorSession.preset ?? ''}`}
              act={requestLibrary}
              presets={!panelEditorKind}
              presetTools={!!panelEditorKind}
              panelKind={panelEditorKind}
              fromSaved={panelEditorKind ? buildPanelEditorProject : undefined}
              targetLabel={
                panelEditorKind
                  ? tr(
                      '{0}資訊版面',
                      {
                        book: tr('書籍／漫畫'),
                        game: tr('遊戲'),
                        music: tr('音樂'),
                        video: tr('影片'),
                        general: tr('一般'),
                      }[panelEditorKind]
                    )
                  : tr('卡片')
              }
              onDirty={setEditorDirty}
              project={
                panelEditorKind
                  ? buildPanelEditorProject(selectedProject)
                  : editorSession.createId && editorSession.createName
                    ? addPreset(
                        presetDraft(selectedProject),
                        editorSession.createName,
                        editorSession.createId,
                        false
                      )
                    : isEditingNonDefaultCardPreset
                      ? selectPreset(selectedProject, editorSession.preset!)
                      : { ...selectedProject, cells: visibleCells(selectedProject) }
              }
              rows={(snapshot.structure ?? snapshot.rows).filter(
                (row) => row.projectId === selectedProjectId && !row.readonly
              )}
              busy={isBusy}
              save={saveEditedLayout}
              previewRow={editorSession.previewRowId}
              close={() => {
                setEditorSession(null)
                setResumeProjectId(selectedProject.projectId)
              }}
            />
          ) : selectedProject && !selectedLink?.error ? (
            <BrowseEntry
              toolbarTarget={toolbarTarget}
              key={selectedProject.projectId}
              project={selectedProject}
              root={selectedLink!.root}
              rows={projectRows}
              sharedFolders={sharedFolders}
              structure={projectStructure}
              selected={selectedRowId}
              onSelect={selectDetailRow}
              onClose={closeDetailRow}
              busy={isBusy}
              act={requestLibrary}
              run={requestExplorer}
              saveDisplay={saveDisplay}
              waitingDisplay={waitingDisplay}
              onDirty={setDetailDirty}
              onOverlay={setHasBrowseOverlay}
              notify={notifyError}
              edit={(category, preset, rowId, createFor) => {
                if (
                  !detailDirty ||
                  window.confirm(tr('還有沒保存的修改，要放棄並去編輯版面嗎？'))
                ) {
                  setEditorSession(
                    createFor
                      ? {
                          category,
                          previewRowId: rowId,
                          createFor,
                          createId: crypto.randomUUID(),
                          createName: createPresetName(selectedProject, createFor),
                        }
                      : { category, preset, previewRowId: rowId }
                  )
                }
              }}
              resume={resumeProjectId === selectedProject.projectId}
              onResumed={() => setResumeProjectId(undefined)}
            />
          ) : (
            <div className="empty">
              <h1>{tr('專案暫不可用')}</h1>
              <p className="path">{selectedLink?.root}</p>
              <p>{tr('資料夾可能已搬移、離線，或資料夾資訊需要復原。')}</p>
              <Alert color="orange" mt="lg">
                {selectedLink?.error ?? tr('請選擇專案或重新連結。')}
              </Alert>
              <Group justify="center" mt="md">
                <Button disabled={isBusy} onClick={beginCreateProject}>
                  {tr('重新連結專案位置')}
                </Button>
                {selectedLink && (
                  <>
                    <Button
                      variant="default"
                      disabled={isBusy}
                      onClick={() => setProjectToRestore(selectedLink.projectId)}
                    >
                      {tr('從備份復原專案')}
                    </Button>
                    <Button
                      variant="default"
                      disabled={isBusy}
                      onClick={() =>
                        requestLibrary({ action: 'unlink', projectId: selectedLink.projectId })
                      }
                    >
                      {tr('從清單移除（資料夾裡的資訊保留）')}
                    </Button>
                  </>
                )}
              </Group>
              {selectedLink && projectToRestore === selectedLink.projectId && (
                <ConfirmBar
                  role="alert"
                  mt="md"
                  size="xs"
                  question={tr('用最近一次正常的備份修復這個專案？壞掉的檔案會另外留著。')}
                  action={tr('從備份復原專案')}
                  disabled={isBusy}
                  onCancel={() => setProjectToRestore('')}
                  onConfirm={() => {
                    setProjectToRestore('')
                    void requestLibrary({
                      action: 'restoreProject',
                      projectId: selectedLink.projectId,
                    })
                  }}
                />
              )}
            </div>
          )}
        </DesktopShell>
      </RefreshContext.Provider>
      <CreateProjectDialog
        opened={isCreateDialogOpen}
        busy={isBusy}
        {...createProject.fields}
        act={requestLibrary}
        link={async (rootToken) => {
          const existingIds = new Set(snapshot.projects.map((link) => link.projectId))
          const result = await requestLibrary({ action: 'link', rootToken })
          if (!result || result.cancelled) return
          setIsCreateDialogOpen(false)
          const addedLink =
            result.snapshot.projects.find((link) => !existingIds.has(link.projectId)) ??
            result.snapshot.projects.at(-1)
          if (addedLink) openProject(addedLink.projectId, undefined, true)
        }}
        close={() => {
          if (
            !isBusy &&
            (createProject.empty || window.confirm(tr('取消新增專案？目前還沒建立任何東西。')))
          ) {
            setIsCreateDialogOpen(false)
          }
        }}
        create={async () => {
          const { input, rootChoice, group } = createProject.fields
          const result = await requestLibrary({
            action: 'create',
            input,
            rootToken: rootChoice!.token,
          })
          if (result && !result.cancelled) {
            const createdProjectId = result.snapshot.projects.at(-1)?.projectId
            if (createdProjectId) {
              if (group) {
                try {
                  await window.desktop.updateWorkspace({
                    action: 'moveProject',
                    projectId: createdProjectId,
                    groupId: group,
                  })
                } catch (error) {
                  notifyError(tr('專案已建立，但群組保存失敗：') + String(error))
                }
              }
              openProject(createdProjectId, undefined, true)
            }
          }
        }}
      />
      <ApplicationSettings
        opened={isAppSettingsOpen}
        close={() => setIsAppSettingsOpen(false)}
        onDirty={setAppearanceDirty}
        act={requestLibrary}
        busy={isBusy}
        start={appSettingsStart}
      />
      {shortcutsStart && (
        <ShortcutsWindow
          opened={shortcutsOpen}
          close={() => setShortcutsOpen(false)}
          start={shortcutsStart}
        />
      )}
      <Modal
        opened={!!projectSettingsDraft}
        onClose={() => {
          if (
            !isBusy &&
            (!isProjectSettingsDirty || window.confirm(tr('放棄尚未保存的專案設定？')))
          ) {
            setProjectSettingsDraft(undefined)
          }
        }}
        title={tr('專案設定 · ') + (savedProjectForDraft?.project?.name ?? '')}
        size="md"
      >
        <KeepLast>
          {projectSettingsDraft && (
            <ProjectSettings
              key={projectSettingsDraft.projectId}
              project={projectSettingsDraft}
              root={savedProjectForDraft?.root ?? ''}
              stats={{
                rootRowId: (snapshot.structure ?? snapshot.rows).find(
                  (r) => r.projectId === projectSettingsDraft.projectId && r.depth === 1
                )?.rowId,
                folders: snapshot.rows.filter(
                  (r) => r.projectId === projectSettingsDraft.projectId && !r.stopped && !!r.record
                ).length,
                excluded: projectSettingsDraft.excludedRelativePaths.length,
                fields: projectSettingsDraft.fieldBindings.length,
              }}
              busy={isBusy}
              dirty={isProjectSettingsDirty}
              change={setProjectSettingsDraft}
              act={requestLibrary}
              close={() => setProjectSettingsDraft(undefined)}
              saved={savedProjectForDraft?.project ?? projectSettingsDraft}
            />
          )}
        </KeepLast>
      </Modal>
      <ProblemsDialog
        opened={isProblemsOpen}
        initialFilter={problemsView ?? 'all'}
        close={() => setProblemsView(null)}
        snapshot={snapshot}
        busy={isBusy}
        act={requestLibrary}
        run={requestExplorer}
        relink={() => {
          setProblemsView(null)
          void beginCreateProject()
        }}
        openFolder={(row) => {
          setProblemsView(null)
          openProject(row.projectId, row.rowId)
        }}
      />
      <Modal
        opened={!!cleanupPreview}
        onClose={() => setCleanupPreview(undefined)}
        title={tr('預覽：你的檔案不會被刪')}
        size="xl"
      >
        <KeepLast>
          {cleanupPreview && (
            <Stack>
              <p>
                {tr('範圍：')}
                {cleanupPreview.scope === 'all'
                  ? tr('全部已連結可存取資料；完成後退出連結')
                  : cleanupPreview.scope === 'private'
                    ? tr('只在這個專案的資訊')
                    : tr('此資料夾所有 M:orph 建立的資訊')}
                {tr('。找到')}
                {cleanupPreview.count} {tr('個資料夾的資訊。')}
              </p>
              <div className="file-list">
                {cleanupPreview.paths.map((itemPath) => (
                  <div key={itemPath}>{itemPath}</div>
                ))}
              </div>
              <Alert color="orange">
                {tr('沒接上的磁碟、不在清單裡的副本不會處理；認不得的檔案一律保留。')}
                {cleanupPreview.skipped.map((skippedMessage, index) => (
                  <div key={index}>{tr(skippedMessage)}</div>
                ))}
              </Alert>
              {cleanupPreview.scope === 'folder' && (
                <Checkbox
                  label={tr('清除後繼續記錄這個資料夾')}
                  checked={shouldRestartAfterCleanup}
                  onChange={(event) => setShouldRestartAfterCleanup(event.currentTarget.checked)}
                />
              )}
              <Button
                color="red"
                disabled={isBusy}
                onClick={async () => {
                  if (
                    await requestLibrary({
                      action: 'cleanup',
                      token: cleanupPreview.token,
                      restart: shouldRestartAfterCleanup,
                    })
                  ) {
                    setCleanupPreview(undefined)
                    setSelectedRowId(undefined)
                  }
                }}
              >
                {tr('確認清除')}
              </Button>
            </Stack>
          )}
        </KeepLast>
      </Modal>
    </>
  )
}
