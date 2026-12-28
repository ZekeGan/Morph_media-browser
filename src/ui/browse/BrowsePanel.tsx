import { Alert, Button, Group, Menu, Text } from '@mantine/core'
import { type RefObject, useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { pathKey } from '../../shared/browse'
import type {
  BrowseState,
  ExplorerRequest,
  ExplorerResponse,
  OverviewEntry,
  ReadingPrefs,
} from '../../shared/explorer'
import { effectiveKind, templateKind } from '../../shared/kind'
import { type FolderRow, type Project, type Request, type Response } from '../../shared/model'

import { Icon } from '../common/icons'
import { loadable } from '../common/loadable'
import { Segments } from '../common/Segments'
import { SlideViews } from '../common/SlideViews'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr } from '../i18n'
import { PanelSkeleton } from '../panel/PanelSkeleton'
import { RightPanel } from '../panel/RightPanel'
import { KindIcon, useParentKind } from './folderKind'
import { useFolderSample } from './folderStats'

import '../media/media-workspace.css'

const FolderContent = loadable(
  async () => (await import('../panel/FolderContent')).FolderContent,
  PanelSkeleton
)

type PanelTab = 'content' | 'settings'

const panelTabs: readonly PanelTab[] = ['content', 'settings']

type Props = {
  act: (request: Request) => Promise<Response | undefined>
  all: FolderRow[]
  browse: BrowseState
  busy: boolean
  canReturnTop: boolean
  child: (name: string) => void
  closeConfig: () => void
  config?: FolderRow
  detail?: FolderRow
  // R-445: opens the layout window on the right panel with this folder picked.
  layoutConfig: (row: FolderRow) => void
  expanded: boolean
  filePreview?: OverviewEntry
  folderMode: boolean
  moveWidth: (event: React.PointerEvent) => void
  navHistory: (delta: number) => void
  // R-537: one layer back (out of the full-width view first).
  back: () => void
  persist: (next: BrowseState) => void
  // Passed in on purpose: a bare `open` would silently resolve to window.open.
  open: (id: string, fromHistory?: number) => Promise<void>
  openConfig: (id: string, tab?: string) => void
  panelBody: React.RefObject<HTMLDivElement | null>
  panelOpen: boolean
  // R-778: filled here; called once a closed panel is out of sight.
  panelGone: RefObject<() => void>
  panelSlot: React.RefObject<HTMLDivElement | null>
  project: Project
  ready: boolean
  resize: { current?: { id: string; start: number; width: number } }
  onPanelTransitionEnd?: React.TransitionEventHandler<HTMLDivElement>
  run: (request: ExplorerRequest) => Promise<ExplorerResponse | undefined>
  toggleExpanded: () => void
  settingsBody: React.ReactNode
  stopWidth: () => void
  togglePanel: () => void
  history: { items: string[]; index: number }
  canEnter: boolean
  switchTo?: FolderRow
  switchDiscard: () => void
  switchStay: () => void
  // R-255: the folder after the shown one in the browse list, and the folder to open straight into reading.
  nextBook?: { name: string; open: (keepImmersive: boolean, settings?: ReadingPrefs) => void }
  readNext?: { id: string; immersive: boolean; resume?: boolean; settings?: ReadingPrefs }
  readNextDone: () => void
}

// The right-hand content panel: folder content or settings tabs, with its resizer and footer.
export function BrowsePanel(props: Props) {
  const {
    act,
    all,
    browse,
    busy,
    canReturnTop,
    child,
    closeConfig,
    config,
    detail,
    layoutConfig,
    expanded,
    filePreview,
    folderMode,
    moveWidth,
    navHistory,
    back,
    persist,
    open,
    openConfig,
    panelBody,
    panelOpen,
    panelGone,
    panelSlot,
    project,
    ready,
    resize,
    onPanelTransitionEnd,
    run,
    toggleExpanded,
    settingsBody,
    stopWidth,
    togglePanel,
    history,
  } = props
  const { canEnter, switchTo, switchDiscard, switchStay, nextBook, readNext, readNextDone } = props
  // R-327: what the folder contains counts too (once its content was read), so a manga folder found by its pictures
  // gets its layout button like one marked by hand.
  const sample = useFolderSample(detail?.rowId)
  const parentKind = useParentKind(detail)
  const kind = detail ? effectiveKind(detail, sample, parentKind) : 'general'
  // A closing panel keeps its content until it is out of sight; only this component is drawn again then.
  const [panelMounted, setPanelMounted] = useState(panelOpen)
  if (panelOpen && !panelMounted) setPanelMounted(true)
  useLayoutEffect(() => {
    panelGone.current = () => setPanelMounted(false)
  }, [])
  // Goes through every folder of the project, so only while the panel is there and the folders changed (R-801).
  const childNames = useMemo(() => {
    if (!panelMounted || detail?.path === undefined) return []
    const parentKey = pathKey(detail.path)
    return all
      .filter(
        (row) =>
          row.record &&
          !row.error &&
          !row.readonly &&
          !row.stopped &&
          pathKey(row.path).replace(/\/[^/]+$/, '') === parentKey
      )
      .map((row) => row.name)
  }, [all, detail?.path, panelMounted])
  // R-778: the panel starts sliding with the shape of the page; its content is drawn right behind, without holding up
  // the first frame.
  const contentReady = useDeferredValue(panelMounted)
  // R-786: content and settings slide. With another folder nothing does: a new key draws the views afresh.
  const tab: PanelTab = config ? 'settings' : 'content'
  const folder = config?.rowId ?? detail?.rowId
  const [shown, setShown] = useState({ tab, folder, key: 0, scrolled: 0 })
  if (shown.tab !== tab || shown.folder !== folder) {
    setShown({
      tab,
      folder,
      key: shown.tab !== tab && shown.folder !== folder ? shown.key + 1 : shown.key,
      scrolled: panelBody.current?.scrollTop ?? 0,
    })
  }
  // The slide does not wait for what comes in; it is drawn right behind.
  const drawnTab = useDeferredValue(tab)
  // The settings on their way out are still drawn once their folder is no longer open.
  const settings = useRef<React.ReactNode>(null)
  if (config) {
    settings.current = (
      <div
        className="folder-panel-dock-settings"
        role="region"
        aria-label={tr('資料夾設定 · ') + config.name}
      >
        {settingsBody}
      </div>
    )
  }
  const wasTab = useRef(tab)
  useLayoutEffect(() => {
    const body = panelBody.current
    if (wasTab.current === tab) return
    wasTab.current = tab
    if (!body) return
    // What comes in starts at its top; what leaves stays where it was scrolled to.
    const leaving = body.querySelector<HTMLElement>(':scope > .panel-views > [data-leaving]')
    if (leaving) leaving.style.top = -shown.scrolled + 'px'
    body.scrollTop = 0
  }, [tab])
  return (
    <div
      ref={panelSlot}
      className="content-panel-slot"
      data-open={panelOpen}
      data-resizing={resize.current?.id === 'panel'}
      aria-hidden={!panelOpen}
      onTransitionEnd={onPanelTransitionEnd}
      style={{ '--panel-width': browse.panelWidth + 'px' } as React.CSSProperties}
    >
      {detail && panelMounted && (
        <RightPanel
          className={templateKind(kind) === 'media' ? 'video-panel' : ''}
          label={tr('資料夾內容')}
          resizerLabel={tr('調整資料夾內容寬度')}
          width={browse.panelWidth}
          onResizeStart={(e) => {
            resize.current = { id: 'panel', start: e.clientX, width: browse.panelWidth }
            e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onResizeMove={moveWidth}
          onResizeEnd={stopWidth}
          bodyRef={panelBody}
          header={
            <>
              <TipIconButton
                label={tr('返回上一個瀏覽位置')}
                className="panel-history"
                aria-label={tr('返回')}
                disabled={!ready || busy || (!expanded && !history.index)}
                variant="subtle"
                onClick={back}
              >
                <Icon name="arrow-left" />
              </TipIconButton>
              <TipIconButton
                label={tr('前進至下一個瀏覽位置')}
                className="panel-history"
                aria-label={tr('前進')}
                disabled={!ready || busy || history.index >= history.items.length - 1}
                variant="subtle"
                onClick={() => navHistory(1)}
              >
                <Icon name="arrow-right" />
              </TipIconButton>
              <strong className="browse-panel-name" title={detail.name}>
                <KindIcon row={detail} size={16} />
                <span>{detail.name}</span>
              </strong>
              {/* R-548: content and settings share the single-row header; low-frequency actions go in ⋯. */}
              <Segments
                className="folder-panel-dock-tabs"
                role="tablist"
                label={tr('詳情面板分頁')}
                value={tab}
                disabled={busy && !config}
                onChange={(next) =>
                  next === 'settings' ? openConfig(detail.rowId) : closeConfig()
                }
                options={[
                  { value: 'content', label: tr('內容') },
                  { value: 'settings', label: tr('設定') },
                ]}
              />
              <TipIconButton
                label={expanded ? tr('還原內容區') : tr('放大內容區')}
                variant="subtle"
                color="gray"
                onClick={toggleExpanded}
              >
                <Icon name={expanded ? 'panel-shrink' : 'panel-expand'} />
              </TipIconButton>
              <Menu position="bottom-end" shadow="md" width={200}>
                <Menu.Target>
                  <TipIconButton
                    label={tr('更多詳情操作')}
                    variant="subtle"
                    color="gray"
                    disabled={busy}
                  >
                    <Icon name="more" />
                  </TipIconButton>
                </Menu.Target>
                <Menu.Dropdown>
                  {canEnter && (
                    <Menu.Item
                      leftSection={<Icon name="arrow-right" size={14} />}
                      disabled={busy}
                      onClick={() => void open(detail.rowId)}
                    >
                      {tr('進入此資料夾')}
                    </Menu.Item>
                  )}
                  <Menu.Item
                    leftSection={<Icon name="folder-go" size={14} />}
                    disabled={busy}
                    onClick={() => void act({ action: 'open', rowId: detail.rowId })}
                  >
                    {tr('在檔案總管開啟')}
                  </Menu.Item>
                  <Menu.Item
                    leftSection={<Icon name="layout" size={14} />}
                    disabled={busy}
                    onClick={() => layoutConfig(detail)}
                  >
                    {tr('詳情版面配置…')}
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
              <TipIconButton
                label={tr('關閉資料夾內容')}
                variant="subtle"
                color="gray"
                onClick={togglePanel}
              >
                <Icon name="close" />
              </TipIconButton>
            </>
          }
          footer={
            <>
              {canReturnTop && !config && (
                <TipIconButton
                  label={tr('返回頂部')}
                  tooltipProps={{ position: 'left' }}
                  className="manga-top"
                  size="lg"
                  radius="xl"
                  variant="default"
                  onClick={() => {
                    const body = panelBody.current
                    if (!body) return
                    // R-462: pictures that finish loading during a smooth scroll can shift it (scroll anchoring), so
                    // it may stop short of the top; once it ends, anything left is closed at once.
                    body.addEventListener(
                      'scrollend',
                      () => body.scrollTop && body.scrollTo({ top: 0 }),
                      {
                        once: true,
                      }
                    )
                    body.scrollTo({
                      top: 0,
                      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches
                        ? 'instant'
                        : 'smooth',
                    })
                    // Chromium sometimes drops a smooth scroll without starting it (no scroll, so no scrollend);
                    // a scroll that has not moved at all shortly after goes to the top at once.
                    const from = body.scrollTop
                    window.setTimeout(() => {
                      if (body.scrollTop && body.scrollTop === from) body.scrollTo({ top: 0 })
                    }, 400)
                  }}
                >
                  <Icon name="arrow-up" size={16} />
                </TipIconButton>
              )}
            </>
          }
        >
          {switchTo && config && (
            <Alert color="orange" className="panel-switch-alert" role="alert">
              <Text size="sm">
                {tr('「{0}」的設定有未保存的變更。要切換到「{1}」嗎？', config.name, switchTo.name)}
              </Text>
              <Group gap="xs" mt="xs">
                <Button size="compact-xs" color="orange" onClick={switchDiscard}>
                  {tr('放棄變更並切換')}
                </Button>
                <Button size="compact-xs" variant="default" onClick={switchStay}>
                  {tr('留在此處')}
                </Button>
              </Group>
            </Alert>
          )}
          <SlideViews
            key={shown.key}
            className="panel-views"
            viewClassName="panel-view"
            value={tab}
            order={panelTabs}
            view={(one) => {
              if (!contentReady || (one === tab && drawnTab !== tab)) return <PanelSkeleton />
              if (one === 'settings') return settings.current
              if (!folderMode && !filePreview) return <p>{tr('選擇檔案以預覽')}</p>
              return (
                <FolderContent
                  key={detail.rowId + '/' + (filePreview?.id ?? 'folder')}
                  selectedFileId={folderMode ? undefined : filePreview?.id}
                  row={detail}
                  project={project}
                  run={run}
                  act={act}
                  busy={busy}
                  configure={(tab) => openConfig(detail.rowId, tab)}
                  onChild={child}
                  mediaPrefs={browse.media}
                  onMediaPrefs={(media) => persist({ ...browse, media })}
                  sourceRows={all}
                  onSource={(id) => void open(id)}
                  nextBook={nextBook}
                  autoRead={
                    readNext?.id === detail.rowId
                      ? readNext.resume
                        ? 'resume'
                        : readNext.immersive
                          ? 'immersive'
                          : 'normal'
                      : undefined
                  }
                  autoReadSettings={readNext?.id === detail.rowId ? readNext.settings : undefined}
                  onAutoRead={readNextDone}
                  childNames={childNames}
                />
              )
            }}
          />
        </RightPanel>
      )}
    </div>
  )
}
