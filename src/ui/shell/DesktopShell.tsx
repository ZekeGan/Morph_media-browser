import { Alert, Badge, Button, Group, Menu, Modal, Stack, Text, TextInput } from '@mantine/core'
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

import type { FolderRow, LinkedProject, Snapshot } from '../../shared/model'
import { applyOrder, type OrderCommand } from '../../shared/sidebar-order'
import {
  defaultWorkspace,
  projectStep,
  sectionIds,
  sectionProjects,
  type WorkspaceCommand,
  type WorkspacePrefs,
  type WorkspaceState,
} from '../../shared/workspace'

import { matchCenterGap } from '../browse/useWidthDrag'
import { BrandMark } from '../common/BrandMark'
import { ConfirmBar } from '../common/ConfirmBar'
import { loadableDialog } from '../common/DialogSlot'
import { EmptyState } from '../common/EmptyState'
import { Fold, FoldArrow, FoldIn } from '../common/Fold'
import { Icon } from '../common/icons'
import { useSteadyLoading } from '../common/loadingFeedback'
import {
  dropFrom,
  endSlide,
  type Grabbed,
  grabbedAt,
  isReducedMotion,
  ItemMoves,
  moveItems,
  slidePane,
} from '../common/moveItems'
import {
  keyName,
  openHelp,
  overlayInPage,
  useChangedKeys,
  usePageShortcuts,
  withKey,
} from '../common/shortcuts'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr, useLocale } from '../i18n'
import { describeError } from '../notices/errors'
import { WindowControls } from './WindowControls'

// Stays once opened, so it remembers the last search.
const SearchDialog = loadableDialog(
  async () => (await import('../search/SearchDialog')).SearchDialog,
  { keep: true }
)

interface Props {
  projects: LinkedProject[]
  rows: FolderRow[]
  selected: string
  busy: boolean
  dirty: boolean
  onSelect: (projectId: string, rowId?: string) => boolean
  // Filled in here: whether a project lies above or below another one in the sidebar.
  stepRef: RefObject<(from: string, to: string) => number>
  onCreate: () => void
  onProblems: (focus?: 'all' | 'pending') => void
  problemCount: number
  pendingCount?: number
  onSettings: () => void
  onRefresh: () => void
  onProjectSettings: (projectId: string) => void
  onOverlay: (value: boolean) => void
  onDirty: (value: boolean) => void
  onSnapshot: (snapshot: Snapshot) => void
  toolbarRef?: (node: HTMLDivElement | null) => void
  editorOpen?: boolean
  banner: ReactNode
  status: string
  children: ReactNode
}

const title = (p: LinkedProject) => p.project?.name ?? tr('待重新連結')

// What is being dragged in the sidebar: `from` is the section of a project's row, `grabbed` where the row was taken.
type Dragged = { kind: 'project' | 'group'; id: string; from?: string; grabbed?: Grabbed }

// R-788: the row of a project by its `data-move`. It keeps it between groups, so it travels there; the row under the
// favorites is another one.
const rowKey = (sectionId: string, projectId: string) =>
  sectionId === 'favorites' ? 'favorites:' + projectId : projectId

// The headings and rows of the sidebar from top to bottom, by their `data-move`.
const shownOrder = (prefs: WorkspacePrefs, projectIds: string[]) =>
  sectionIds(prefs).flatMap((id) => [
    'section:' + id,
    ...sectionProjects(projectIds, prefs, id).map((projectId) => rowKey(id, projectId)),
  ])

export function DesktopShell(props: Props) {
  useLocale()
  const { projects, selected, onOverlay, onDirty } = props
  const [workspace, setWorkspace] = useState<WorkspaceState>({ prefs: defaultWorkspace() })
  const [ready, setReady] = useState(false)
  const [saving, setSaving] = useState(false)
  const saveSpinning = useSteadyLoading(saving)
  const [error, setError] = useState('')
  const [liveWidth, setLiveWidth] = useState<number>()
  // R-500: the width being dragged to and the frame waiting to write it.
  const dragWidth = useRef(0)
  const dragFrame = useRef<number | undefined>(undefined)
  const [form, setForm] = useState<{ id?: string; original: string }>()
  const [name, setName] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [dragging, setDragging] = useState<Dragged>()
  // dragover can arrive before React re-renders with the new state; the ref is set at once, so a quick drag is
  // never refused (which would silently cancel the drop).
  const dragNow = useRef<Dragged>(undefined)
  const startDrag = (value: Dragged) => {
    dragNow.current = value
    setDragging(value)
  }
  const [dropTarget, setDropTarget] = useState('')
  const [groupDrop, setGroupDrop] = useState<{ id: string; after: boolean }>()
  const [openMenu, setOpenMenu] = useState('')
  // The group whose deletion waits for a second press, in the sidebar under its heading (R-758).
  const [groupToDelete, setGroupToDelete] = useState('')
  const resizing = useRef(false)
  const sidebarSlot = useRef<HTMLDivElement>(null)
  const sidebarGroups = useRef<HTMLDivElement>(null)
  const sidebarToggle = useRef<HTMLButtonElement>(null)
  const middle = useRef<HTMLElement>(null)
  const idsKey = projects.map((p) => p.projectId).join('|')
  useEffect(() => {
    let alive = true
    window.desktop
      .workspace()
      .then((state) => {
        if (alive) {
          setWorkspace(state)
          setError('')
          setReady(true)
        }
      })
      .catch((e) => {
        if (alive) {
          setError(String(e))
          setReady(true)
        }
      })
    return () => {
      alive = false
    }
  }, [idsKey])
  useEffect(() => {
    onOverlay(searchOpen || !!form)
    return () => onOverlay(false)
  }, [searchOpen, form, onOverlay])
  useEffect(() => {
    onDirty(!!form && name !== form.original)
    return () => onDirty(false)
  }, [form, name, onDirty])
  // One save after the other, so the last answer is the newest state.
  const lastSave = useRef<Promise<unknown>>(Promise.resolve())
  const queueSave = useCallback((save: () => Promise<void>) => {
    const saved = lastSave.current.then(save)
    lastSave.current = saved.catch(() => {})
    return saved
  }, [])
  const mutate = useCallback(
    async (command: WorkspaceCommand) => {
      setSaving(true)
      try {
        await queueSave(async () => setWorkspace(await window.desktop.updateWorkspace(command)))
        setError('')
        return true
      } catch (e) {
        setError(String(e))
        return false
      } finally {
        setSaving(false)
      }
    },
    [queueSave]
  )
  // R-810: a new order shows at once. Until the answer to its commands is back they are applied on top of what was
  // saved, so the answer to one drop does not undo the next; one that failed is left out again.
  const [unsavedOrders, setUnsavedOrders] = useState<OrderCommand[][]>([])
  const projectIds = projects.map((p) => p.projectId)
  // A failed settings write must not hide otherwise usable projects.
  const placements = { ...workspace.prefs.projects }
  projectIds.forEach((id, i) => {
    if (!placements[id]) placements[id] = { groupId: null, favorite: false, addedOrder: i + 1 }
  })
  const prefs = unsavedOrders
    .flat()
    .reduce<WorkspacePrefs>((shown, command) => applyOrder(shown, projectIds, command), {
      ...workspace.prefs,
      projects: placements,
    })
  const order = shownOrder(prefs, projectIds)
  // False when everything is at its place already.
  const arrange = (...commands: OrderCommand[]) => {
    const next = commands.reduce((shown, command) => applyOrder(shown, projectIds, command), prefs)
    if (shownOrder(next, projectIds).join() === order.join()) return false
    setUnsavedOrders((waiting) => [...waiting, commands])
    setError('')
    void queueSave(async () => {
      for (const command of commands) setWorkspace(await window.desktop.updateWorkspace(command))
    })
      .catch((e) => setError(String(e)))
      .finally(() => setUnsavedOrders((waiting) => waiting.filter((one) => one !== commands)))
    return true
  }
  // R-550: temporarily collapse the project sidebar while the layout editor is open, restoring on exit.
  const [editorSidebarOverride, setEditorSidebarOverride] = useState(false)
  useEffect(() => {
    setEditorSidebarOverride(false)
  }, [props.editorOpen])
  const sidebarHidden = !!prefs.sidebarHidden || (!!props.editorOpen && !editorSidebarOverride)
  // While the sidebar is hidden, resting the pointer on its button in the top bar lays it over the page without moving
  // anything; it goes away again when the pointer leaves or a project is picked. The window's left edge does not open
  // it (R-360): the pointer passes there too often by accident.
  const [peek, setPeek] = useState(false)
  const peekTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const peeking = peek && sidebarHidden
  // Closing on purpose (Esc, picking a project) while the pointer rests on the button must not reopen it: the browser
  // sends a mouse move after the layout change, which the button would take as a fresh hover.
  // So it stays closed until the pointer has left the button once.
  const peekBlocked = useRef(false)
  const closePeekNow = () => {
    setPeek(false)
    peekBlocked.current = true
    const away = (event: MouseEvent) => {
      if (sidebarToggle.current?.contains(event.target as Node)) return
      peekBlocked.current = false
      window.removeEventListener('mousemove', away)
    }
    window.addEventListener('mousemove', away)
  }
  const openPeek = () => {
    clearTimeout(peekTimer.current)
    // Immersive reading owns the left edge for its tool rail.
    if (document.querySelector('.reader-focused')) return
    if (sidebarHidden && !peekBlocked.current) setPeek(true)
  }
  const closePeekSoon = () => {
    clearTimeout(peekTimer.current)
    peekTimer.current = setTimeout(function check() {
      // A menu or dialog opened from the sidebar keeps it in place until it is closed.
      const open = overlayInPage(
        '.mantine-Menu-dropdown,.mantine-Modal-content,.mantine-Popover-dropdown'
      )
      if (open) peekTimer.current = setTimeout(check, 400)
      else setPeek(false)
    }, 300)
  }
  useEffect(() => {
    if (!peeking) return
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !overlayInPage('.mantine-Menu-dropdown,.mantine-Modal-content')) {
        closePeekNow()
      }
    }
    // Captured first: the button's tooltip takes Esc for itself on the document and stops it there (R-360).
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [peeking])
  useEffect(() => () => clearTimeout(peekTimer.current), [])
  const selectFromSidebar = (id: string) => {
    props.onSelect(id)
    closePeekNow()
  }
  // R-778: the sidebar slides over the page or away from its place; the page is laid out once, when it has stopped.
  const sidebarWas = useRef({ sidebarHidden, peeking, ready })
  useLayoutEffect(() => {
    const slot = sidebarSlot.current
    const pane = slot?.querySelector<HTMLElement>(':scope > .project-sidebar')
    if (!slot || !pane) return
    const was = sidebarWas.current
    sidebarWas.current = { sidebarHidden, peeking, ready }
    if (was.sidebarHidden !== sidebarHidden && was.ready && middle.current && !isReducedMotion()) {
      slidePane({
        slot,
        pane,
        side: 'left',
        open: !sidebarHidden,
        isShown: was.peeking,
        middle: middle.current,
      })
      if (slot.dataset.sliding === 'docked') matchCenterGap(slot)
    } else if (was.sidebarHidden !== sidebarHidden || peeking) endSlide(slot)
    // Opened for good while peeking: closing it later must slide it away, not bring the peek back.
    if (!sidebarHidden) setPeek(false)
    if (sidebarHidden && slot.contains(document.activeElement)) sidebarToggle.current?.focus()
    slot.inert = sidebarHidden && !peeking
  }, [sidebarHidden, peeking, ready])
  useLayoutEffect(() => {
    const slot = sidebarSlot.current
    return () => {
      if (slot) endSlide(slot)
    }
  }, [])
  const members = (section: string) =>
    sectionProjects(projectIds, prefs, section).map((id) =>
      projects.find((p) => p.projectId === id)!
    )
  const unclassified = members('unclassified')
  const favorites = members('favorites')
  const sections = sectionIds(prefs)
  useLayoutEffect(() => {
    props.stepRef.current = (from, to) => projectStep(projectIds, prefs, from, to)
  })
  const locked = props.busy || saving || !ready || !!workspace.error
  const isSaving = saving || unsavedOrders.length > 0
  const toggleSidebar = () => {
    if (props.editorOpen && !prefs.sidebarHidden) setEditorSidebarOverride((open) => !open)
    else void mutate({ action: 'layout', sidebarHidden: !prefs.sidebarHidden })
  }
  usePageShortcuts(
    props.editorOpen ? 'editor' : 'main',
    {
      'app.search': form ? undefined : () => setSearchOpen(true),
      'app.sidebar': locked ? undefined : toggleSidebar,
      'app.refresh': selected && !props.busy ? props.onRefresh : undefined,
    },
    ['app.search', 'app.sidebar', 'app.refresh']
  )
  useChangedKeys()
  const closeForm = () => {
    if (!form || name === form.original || window.confirm(tr('放棄尚未保存的群組名稱？'))) {
      setForm(undefined)
    }
  }
  const editGroup = (id?: string) => {
    const original = prefs.groups.find((g) => g.id === id)?.name ?? ''
    setName(original)
    setForm({ id, original })
  }
  const move = (projectId: string, groupId: string | null) =>
    arrange({ action: 'moveProject', projectId, groupId })
  const endDrag = () => {
    dragNow.current = undefined
    setDragging(undefined)
    setDropTarget('')
    setGroupDrop(undefined)
  }
  const groupAfter = (e: React.DragEvent<HTMLElement>) => {
    const heading = e.currentTarget.querySelector('.section-heading')!.getBoundingClientRect()
    return e.clientY >= heading.top + heading.height / 2
  }
  const drop = (e: React.DragEvent<HTMLElement>, sectionId: string, beforeId?: string) => {
    e.stopPropagation()
    const id = e.dataTransfer.getData('application/x-media-viewer-project')
    const groupId = e.dataTransfer.getData('application/x-media-viewer-group')
    if (!locked && groupId && groupId !== sectionId && sections.includes(groupId)) {
      e.preventDefault()
      const ids = sections.filter((v) => v !== groupId)
      ids.splice(ids.indexOf(sectionId) + (groupAfter(e) ? 1 : 0), 0, groupId)
      if (arrange({ action: 'reorderSections', ids })) {
        dropFrom('section:' + groupId, e, dragNow.current?.grabbed)
      }
    }
    if (!locked && projects.some((p) => p.projectId === id) && id !== beforeId) {
      e.preventDefault()
      const intoGroupId = sectionId === 'unclassified' ? null : sectionId
      const commands: OrderCommand[] =
        sectionId === 'favorites'
          ? [{ action: 'reorderProject', projectId: id, sectionId, beforeId }]
          : [{ action: 'moveProject', projectId: id, groupId: intoGroupId, beforeId }]
      if (sectionId === 'favorites' && !prefs.projects[id].favorite) {
        commands.unshift({ action: 'favorite', projectId: id, value: true })
      }
      // R-788, R-810: the row travels from the pointer, starting in the very next frame.
      if (arrange(...commands)) dropFrom(rowKey(sectionId, id), e, dragNow.current?.grabbed)
    }
    endDrag()
  }
  const shiftSection = (id: string, delta: number) => {
    const ids = [...sections]
    const i = ids.indexOf(id)
    const j = i + delta
    if (j < 0 || j >= ids.length) return
    ;[ids[i], ids[j]] = [ids[j], ids[i]]
    arrange({ action: 'reorderSections', ids })
  }
  const projectRow = (p: LinkedProject, sectionId: string) => (
    <div
      key={p.projectId}
      className={`sidebar-project ${selected === p.projectId ? 'selected' : ''} ${dropTarget === sectionId + ':' + p.projectId ? 'insert-before' : ''} ${dragging?.id === p.projectId && dragging.from === sectionId ? 'dragging' : ''}`}
      data-move={rowKey(sectionId, p.projectId)}
      data-move-with={'section:' + sectionId}
      draggable={!locked}
      onDragOver={(e) => {
        if (!locked && dragNow.current?.kind === 'project') {
          e.preventDefault()
          e.stopPropagation()
          e.dataTransfer.dropEffect = 'move'
          setDropTarget(sectionId + ':' + p.projectId)
        }
      }}
      onDrop={(e) => {
        if (dragNow.current?.kind === 'project') drop(e, sectionId, p.projectId)
      }}
      onDragStart={(e) => {
        e.stopPropagation()
        e.dataTransfer.setData('application/x-media-viewer-project', p.projectId)
        e.dataTransfer.effectAllowed = 'move'
        const grabbed = grabbedAt(e.currentTarget, e)
        startDrag({ kind: 'project', id: p.projectId, from: sectionId, grabbed })
      }}
      onDragEnd={endDrag}
    >
      <button
        className="project-select"
        disabled={props.busy}
        title={p.root}
        aria-label={tr('開啟專案 {0}', title(p))}
        onClick={() => selectFromSidebar(p.projectId)}
      >
        <span className="project-mark">
          {p.error ? (
            <span className="ui-dot is-warning" aria-hidden="true" />
          ) : (
            <Icon name="folder" size={14} />
          )}
        </span>
        <span className="project-name">{title(p)}</span>
      </button>
      <div
        className={`project-actions ${openMenu === 'project:' + sectionId + ':' + p.projectId ? 'menu-open' : ''}`}
      >
        <TipIconButton
          label={prefs.projects[p.projectId].favorite ? tr('取消最愛') : tr('加入最愛')}
          size={24}
          variant="subtle"
          color={prefs.projects[p.projectId].favorite ? undefined : 'gray'}
          aria-label={`${prefs.projects[p.projectId].favorite ? tr('取消最愛') : tr('加入最愛')} ${title(p)}`}
          disabled={locked}
          onClick={() =>
            void mutate({
              action: 'favorite',
              projectId: p.projectId,
              value: !prefs.projects[p.projectId].favorite,
            })
          }
        >
          <Icon name="heart" size={14} filled={prefs.projects[p.projectId].favorite} />
        </TipIconButton>
        <Menu
          position="right-start"
          withinPortal
          opened={openMenu === 'project:' + sectionId + ':' + p.projectId}
          onChange={(opened) =>
            setOpenMenu(opened ? 'project:' + sectionId + ':' + p.projectId : '')
          }
        >
          <Menu.Target>
            <TipIconButton
              label={tr('更多')}
              size={24}
              aria-label={tr('專案選單 {0}', title(p))}
              variant="subtle"
              color="gray"
              disabled={locked}
            >
              <Icon name="more" size={14} />
            </TipIconButton>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Label>{title(p)}</Menu.Label>
            <Menu.Item
              disabled={!p.project || !!p.error}
              onClick={() => props.onProjectSettings(p.projectId)}
            >
              {tr('專案設定')}
            </Menu.Item>
            <Menu.Divider />
            <Menu.Label>{tr('移至群組')}</Menu.Label>
            <Menu.Item onClick={() => move(p.projectId, null)}>{tr('未分類')}</Menu.Item>
            {prefs.groups.map((g) => (
              <Menu.Item key={g.id} onClick={() => move(p.projectId, g.id)}>
                {g.name}
              </Menu.Item>
            ))}
          </Menu.Dropdown>
        </Menu>
      </div>
    </div>
  )
  const section = (
    id: string,
    label: string,
    items: LinkedProject[],
    collapsed: boolean,
    custom = false
  ) => (
    <section
      key={id}
      className={`sidebar-section ${dragging?.kind === 'project' ? 'drop-ready' : ''} ${dragging?.kind === 'group' && dragging.id === id ? 'dragging' : ''} ${dropTarget === id + ':end' ? 'insert-end' : ''} ${groupDrop?.id === id ? (groupDrop.after ? 'group-insert-after' : 'group-insert-before') : ''}`}
      data-group-id={id}
      onDragOver={(e) => {
        const dragging = dragNow.current
        if (locked || !dragging) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        if (dragging.kind === 'group') {
          setDropTarget('')
          setGroupDrop(dragging.id === id ? undefined : { id, after: groupAfter(e) })
        } else setDropTarget(id + ':end')
      }}
      onDrop={(e) => drop(e, id)}
    >
      <div className="section-heading" data-move={'section:' + id}>
        <button
          className="section-toggle"
          disabled={locked}
          draggable={!locked}
          title={tr('拖曳調整群組順序；Alt+↑／↓ 亦可移動')}
          onDragStart={(e) => {
            e.stopPropagation()
            e.dataTransfer.setData('application/x-media-viewer-group', id)
            e.dataTransfer.effectAllowed = 'move'
            startDrag({ kind: 'group', id, grabbed: grabbedAt(e.currentTarget.parentElement!, e) })
            setOpenMenu('')
          }}
          onDragEnd={endDrag}
          data-alt-arrows
          onKeyDown={(e) => {
            if (!locked && e.altKey && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
              e.preventDefault()
              shiftSection(id, e.key === 'ArrowUp' ? -1 : 1)
            }
          }}
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? tr('展開') : tr('收合')} ${label}`}
          onClick={() =>
            void mutate(
              custom
                ? { action: 'collapseGroup', id, value: !collapsed }
                : {
                    action: 'collapseSection',
                    section: id as 'favorites' | 'unclassified',
                    value: !collapsed,
                  }
            )
          }
        >
          <span className="section-label">{label}</span>
          <FoldArrow open={!collapsed} size={14} />
          <span className="section-count">{items.length}</span>
        </button>
        <div className={`group-actions ${openMenu === 'group:' + id ? 'menu-open' : ''}`}>
          <Menu
            position="right-start"
            withinPortal
            opened={openMenu === 'group:' + id}
            onChange={(opened) => setOpenMenu(opened ? 'group:' + id : '')}
          >
            <Menu.Target>
              <TipIconButton
                label={tr('更多')}
                aria-label={tr('管理群組 {0}', label)}
                variant="subtle"
                color="gray"
                disabled={locked}
              >
                <Icon name="more" />
              </TipIconButton>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item onClick={() => editGroup()}>{tr('新增群組')}</Menu.Item>
              {custom && (
                <>
                  <Menu.Item onClick={() => editGroup(id)}>{tr('重新命名群組')}</Menu.Item>
                  <Menu.Divider />
                  <Menu.Item
                    color="red"
                    onClick={() => {
                      if (items.length) setGroupToDelete(id)
                      else void mutate({ action: 'removeGroup', id })
                    }}
                  >
                    {tr('刪除群組')}
                  </Menu.Item>
                </>
              )}
            </Menu.Dropdown>
          </Menu>
        </div>
      </div>
      <FoldIn>
        {groupToDelete === id && (
          <ConfirmBar
            role="alert"
            question={tr(
              '刪除「{0}」群組？其中 {1} 個專案會移至未分類，資料及收藏保留。',
              label,
              items.length
            )}
            action={tr('刪除群組')}
            color="red"
            disabled={locked}
            onCancel={() => setGroupToDelete('')}
            onConfirm={() => {
              setGroupToDelete('')
              void mutate({ action: 'removeGroup', id })
            }}
          />
        )}
      </FoldIn>
      <Fold open={!collapsed}>
        <div className="section-projects">
          {items.length ? (
            items.map((p) => projectRow(p, id))
          ) : (
            <p
              className="section-empty"
              data-move={'empty:' + id}
              data-move-with={'section:' + id}
              title={id === 'favorites' ? tr('點專案愛心加入最愛') : undefined}
            >
              {custom
                ? tr('拖入專案，或用專案選單移動')
                : id === 'favorites'
                  ? tr('尚無最愛')
                  : tr('沒有未分類的專案')}
            </p>
          )}
        </div>
      </Fold>
    </section>
  )
  return (
    <div className="desktop-shell">
      <header className="titlebar">
        <button
          className="app-brand"
          aria-label={tr('返回首頁')}
          title={tr('首頁')}
          disabled={props.busy}
          onClick={() => props.onSelect('')}
        >
          <BrandMark height={17} />
        </button>
        <TipIconButton
          label={withKey(sidebarHidden ? tr('顯示專案欄') : tr('隱藏專案欄'), 'app.sidebar')}
          ref={sidebarToggle}
          color="gray"
          variant="subtle"
          aria-label={tr('切換專案欄')}
          disabled={locked}
          onMouseEnter={openPeek}
          onMouseLeave={() => peeking && closePeekSoon()}
          onClick={toggleSidebar}
        >
          <Icon name="panel-left" />
        </TipIconButton>
        <div className="global-search">
          <button
            className="search-launcher"
            aria-label={tr('開啟搜尋')}
            onClick={() => setSearchOpen(true)}
          >
            <Icon name="search" /> {tr('搜尋資料夾')}
            <kbd>{keyName('app.search').replaceAll('+', ' ')}</kbd>
          </button>
        </div>
        {selected && <div className="project-toolbar-slot" ref={props.toolbarRef} />}
        {props.dirty && (
          <span className="dirty-indicator" title={tr('尚未保存')}>
            ●
          </span>
        )}
        {selected && (
          <TipIconButton
            label={withKey(tr('重新整理'), 'app.refresh')}
            aria-label={tr('重新整理')}
            className="global-refresh"
            variant="subtle"
            color="gray"
            disabled={props.busy}
            onClick={props.onRefresh}
          >
            <Icon name="refresh" />
          </TipIconButton>
        )}
        <TipIconButton
          label={withKey(tr('快捷鍵'), 'app.help')}
          aria-label={tr('快捷鍵')}
          className="global-shortcuts"
          variant="subtle"
          color="gray"
          onClick={() => openHelp(props.editorOpen ? 'edit' : 'browse')}
        >
          <Icon name="keyboard" />
        </TipIconButton>
        <TipIconButton
          label={tr('應用程式設定')}
          className="global-settings"
          variant="subtle"
          color="gray"
          disabled={props.busy}
          onClick={props.onSettings}
        >
          <Icon name="settings" />
        </TipIconButton>
        <WindowControls onError={setError} />
      </header>
      <div className="desktop-body">
        <div
          ref={sidebarSlot}
          className="sidebar-slot"
          data-open={!sidebarHidden}
          data-peek={peeking}
          onMouseEnter={() => peeking && clearTimeout(peekTimer.current)}
          onMouseLeave={() => peeking && closePeekSoon()}
          data-resizing={liveWidth !== undefined}
          aria-hidden={sidebarHidden && !peeking}
          style={
            { '--sidebar-width': (liveWidth ?? prefs.sidebarWidth) + 'px' } as React.CSSProperties
          }
        >
          <aside className="project-sidebar" style={{ width: liveWidth ?? prefs.sidebarWidth }}>
            <div className="sidebar-tools">
              <TipIconButton
                label={tr('首頁')}
                variant="subtle"
                color="gray"
                disabled={props.busy}
                onClick={() => selectFromSidebar('')}
              >
                <Icon name="home" />
              </TipIconButton>
            </div>
            <div ref={sidebarGroups} className="sidebar-groups">
              <div className="groups-title">
                <span>{tr('我的群組')}</span>
                <TipIconButton
                  label={tr('新增群組')}
                  variant="subtle"
                  color="gray"
                  disabled={locked}
                  onClick={() => editGroup()}
                >
                  <Icon name="plus" />
                </TipIconButton>
              </div>
              {/* R-788, R-792: headings and rows travel each on its own, so a moved group and a row in it never add up.
                  Folding a group leaves the order as it is: the fold itself moves what follows. */}
              <ItemMoves list={sidebarGroups} order={order} selector="[data-move]" fades />
              {sections.map((id) => {
                const group = prefs.groups.find((g) => g.id === id)
                return section(
                  id,
                  group?.name ?? (id === 'favorites' ? tr('最愛') : tr('未分類')),
                  members(id),
                  group?.collapsed ??
                    (id === 'favorites'
                      ? prefs.collapsed.favorites
                      : (prefs.collapsed.unclassified ?? prefs.collapsed.recent)),
                  !!group
                )
              })}
            </div>
            <div className="sidebar-footer">
              <Button
                aria-label={tr('新增專案')}
                fullWidth
                variant="subtle"
                color="gray"
                disabled={props.busy}
                onClick={props.onCreate}
              >
                <Icon name="plus" size={16} /> {tr('新增專案')}
              </Button>
            </div>
          </aside>
          <div
            role="separator"
            tabIndex={0}
            aria-label={tr('調整專案欄寬')}
            aria-orientation="vertical"
            aria-valuemin={200}
            aria-valuemax={360}
            aria-valuenow={liveWidth ?? prefs.sidebarWidth}
            className="sidebar-resizer"
            onPointerDown={(e) => {
              if (locked) return
              resizing.current = true
              e.currentTarget.setPointerCapture(e.pointerId)
            }}
            // R-500: while dragging, the width is written straight to the sidebar once per frame; the shell renders
            // again only when the drag ends. R-579: meanwhile the sidebar lies over the center pane (its slot keeps
            // its place), so the center is laid out again only once, when the drag ends.
            onPointerMove={(e) => {
              if (!resizing.current) return
              const slot = e.currentTarget.closest<HTMLElement>('.sidebar-slot')
              dragWidth.current = Math.round(Math.min(360, Math.max(200, e.clientX)))
              if (slot && !slot.dataset.dragging) {
                slot.dataset.resizing = 'true'
                slot.dataset.dragging = 'true'
                matchCenterGap(slot)
              }
              dragFrame.current ??= requestAnimationFrame(() => {
                dragFrame.current = undefined
                slot
                  ?.querySelector<HTMLElement>(':scope > .project-sidebar')
                  ?.style.setProperty('width', dragWidth.current + 'px')
              })
            }}
            onPointerUp={(e) => {
              if (!resizing.current) return
              resizing.current = false
              if (dragFrame.current !== undefined) cancelAnimationFrame(dragFrame.current)
              dragFrame.current = undefined
              e.currentTarget.releasePointerCapture(e.pointerId)
              const width = Math.round(Math.min(360, Math.max(200, e.clientX)))
              // The slot takes the new width before the sidebar stops lying over the center; otherwise it is cut
              // back to the old width for a frame.
              const slot = e.currentTarget.closest<HTMLElement>('.sidebar-slot')
              const finish = () => {
                if (slot) {
                  slot.style.setProperty('--sidebar-width', width + 'px')
                  void slot.offsetWidth
                  delete slot.dataset.dragging
                }
                // Held until the saved width comes back, so the sidebar does not jump to the old one meanwhile.
                setLiveWidth(width)
                void mutate({ action: 'layout', sidebarWidth: width }).finally(() =>
                  setLiveWidth(undefined)
                )
              }
              // R-782: the page is laid out once, here, and its items travel to their new places.
              if (middle.current) moveItems(middle.current, finish)
              else finish()
            }}
            onPointerCancel={(e) => {
              resizing.current = false
              if (dragFrame.current !== undefined) cancelAnimationFrame(dragFrame.current)
              dragFrame.current = undefined
              // Back to the saved width, which the page was not told about while dragging.
              const slot = e.currentTarget.closest<HTMLElement>('.sidebar-slot')
              if (!slot) return
              slot.dataset.resizing = 'false'
              delete slot.dataset.dragging
              slot.style.setProperty('--sidebar-width', prefs.sidebarWidth + 'px')
              slot
                .querySelector<HTMLElement>(':scope > .project-sidebar')
                ?.style.setProperty('width', prefs.sidebarWidth + 'px')
            }}
            onKeyDown={(e) => {
              if (!locked && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
                e.preventDefault()
                void mutate({
                  action: 'layout',
                  sidebarWidth:
                    e.key === 'Home'
                      ? 200
                      : e.key === 'End'
                        ? 360
                        : Math.max(
                            200,
                            Math.min(360, prefs.sidebarWidth + (e.key === 'ArrowRight' ? 10 : -10))
                          ),
                })
              }
            }}
          />
        </div>
        <main ref={middle} className={'content' + (selected ? ' workspace-content' : '')}>
          {(error || workspace.error) && (
            <Alert color="orange" mb="md" title={tr('側欄／視窗設定')}>
              {describeError(error || workspace.error).message}
              {describeError(error || workspace.error).hint && (
                <Text size="sm" c="dimmed">
                  {describeError(error || workspace.error).hint}
                </Text>
              )}
            </Alert>
          )}
          {props.banner}
          {selected ? (
            props.children
          ) : (
            <div className="home-page">
              <div className="home-intro">
                <Badge variant="light" color="gray">
                  {tr('本機資料夾檢視器')}
                </Badge>
                <h1>{tr('你的資料夾，你的瀏覽方式')}</h1>
                <p>{tr('從一個資料夾開始，把收藏整理成適合自己的畫面。')}</p>
                <Group>
                  <Button onClick={props.onCreate} disabled={props.busy}>
                    <Icon name="plus" size={16} /> {tr('新增專案')}
                  </Button>
                </Group>
                {/* R-542: when no projects exist yet, show a 3-step minimal workflow instead of an empty Unclassified box. */}
                {!projects.length && (
                  <ol className="home-steps" aria-label={tr('本機資料夾檢視器')}>
                    <li>
                      <Icon name="folder" size={18} />
                      <span>{tr('選擇資料夾')}</span>
                    </li>
                    <li>
                      <Icon name="grid" size={18} />
                      <span>{tr('瀏覽與檢視')}</span>
                    </li>
                    <li>
                      <Icon name="layout" size={18} />
                      <span>{tr('自訂版面')}</span>
                    </li>
                  </ol>
                )}
              </div>
              {favorites.length > 0 && (
                <div className="home-section">
                  <h2>{tr('我的最愛')}</h2>
                  <div className="home-projects">
                    {favorites.map((p) => (
                      <button
                        key={p.projectId}
                        disabled={props.busy}
                        onClick={() => props.onSelect(p.projectId)}
                      >
                        <span>
                          <Icon name="heart" filled />
                        </span>
                        <strong>{title(p)}</strong>
                        <small>{p.root}</small>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {projects.length > 0 && (
                <div className="home-section">
                  <h2>{tr('未分類')}</h2>
                  {unclassified.length ? (
                    <div className="home-projects">
                      {unclassified.map((p) => (
                        <button
                          key={p.projectId}
                          disabled={props.busy}
                          onClick={() => props.onSelect(p.projectId)}
                        >
                          <span>
                            <Icon name="folder" />
                          </span>
                          <strong>{title(p)}</strong>
                          <small>{p.root}</small>
                          <em>{p.error ? tr('需要重新連結') : tr('開啟專案 →')}</em>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <EmptyState
                      isCompact
                      icon="folder"
                      text={tr('目前專案都已歸組；可從左側群組開啟。')}
                    />
                  )}
                </div>
              )}
              {projects.some((p) => p.error) && (
                <div className="home-section">
                  <h2>{tr('需要處理')}</h2>
                  {projects
                    .filter((p) => p.error)
                    .map((p) => (
                      <button
                        className="problem-project"
                        key={p.projectId}
                        disabled={props.busy}
                        onClick={() => props.onSelect(p.projectId)}
                      >
                        <strong>{title(p)}</strong>
                        <span>{p.root}</span>
                        <small>{p.error}</small>
                      </button>
                    ))}
                </div>
              )}
            </div>
          )}
        </main>
      </div>
      <footer className="statusbar">
        <span role="status" key={isSaving ? 'saving' : props.status}>
          {isSaving ? tr('保存側欄設定…') : props.status}
        </span>
        <span>{tr('{0} 個已連結專案', String(projects.length))}</span>
        <span className="status-version" title={tr('應用程式版本')}>
          v{__APP_VERSION__}
        </span>
        {!!props.pendingCount && (
          <button
            onClick={() => props.onProblems('pending')}
            className="status-pending"
            aria-label={tr('查看待確認項目')}
          >
            {tr('{0} 項待確認', props.pendingCount)}
          </button>
        )}
        <button
          onClick={() => props.onProblems('all')}
          className={props.problemCount ? 'status-problems has-problems' : 'status-problems'}
          aria-label={tr('查看問題')}
        >
          {props.problemCount ? tr('{0} 個問題', props.problemCount) : tr('沒有問題')}
        </button>
      </footer>
      <Modal
        opened={!!form}
        onClose={closeForm}
        title={form?.id ? tr('重新命名群組') : tr('新增群組')}
        size="sm"
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            if (saving) return
            if (
              await mutate(
                form?.id
                  ? { action: 'renameGroup', id: form.id, name }
                  : { action: 'createGroup', name }
              )
            ) {
              setForm(undefined)
            }
          }}
        >
          <Stack>
            <TextInput
              label={tr('群組名稱')}
              placeholder={tr('例如：動作遊戲、愛情漫畫')}
              value={name}
              maxLength={60}
              autoFocus
              onChange={(e) => setName(e.currentTarget.value)}
              required
            />
            {error && <Alert color="red">{error}</Alert>}
            <Group justify="flex-end">
              <Button variant="default" onClick={closeForm}>
                {tr('取消')}
              </Button>
              <Button type="submit" loading={saveSpinning} disabled={!name.trim()}>
                {tr('保存群組')}
              </Button>
            </Group>
          </Stack>
        </form>
      </Modal>
      <SearchDialog
        opened={searchOpen}
        close={() => setSearchOpen(false)}
        selected={selected}
        projects={projects}
        onSelect={props.onSelect}
        onSnapshot={props.onSnapshot}
        dirty={props.dirty}
      />
    </div>
  )
}
