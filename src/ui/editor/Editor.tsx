import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { type Layout, useContainerWidth } from 'react-grid-layout'
import { transformStrategy } from 'react-grid-layout/core'

import { cellFieldIds, isFilled } from '../../shared/cells'
import { cellType, isFieldKind } from '../../shared/explorer'
import { bindCellToGroup, freeGroupName, groupFromFallbacks } from '../../shared/fieldGroups'
import { effectiveKind, type FolderKind } from '../../shared/kind'
import {
  addCommonFields,
  addPreset,
  editorFields,
  extremePreviewRow,
  presetDraft,
  renamePreset,
  samplePreviewRow,
  selectPreset,
  syncPresetDraft,
} from '../../shared/layouts'
import { isGameFolder } from '../../shared/media'
import {
  type Cell,
  type CellKind,
  type FieldDeletionPreview,
  fieldValue,
  type FolderRow,
  type Project,
  type Request,
  type Response,
} from '../../shared/model'

import { cellHasContent, cellHints, cellLabels } from '../cells/cellRegistry'
import { usePendingAction } from '../common/loadingFeedback'
import { usePageShortcuts } from '../common/shortcuts'
import { t as tr, useLocale } from '../i18n'
import { commonFieldNames } from './commonFields'
import { EditorCanvas } from './EditorCanvas'
import { EditorDialogs } from './EditorDialogs'
import { localDragPosition } from './editorDrag'
import { EditorInspector, type InspectorTab } from './EditorInspector'
import { buildStarterCells, duplicateCell, EXTREME, removeCell } from './editorOps'
import { EditorPalette } from './EditorPalette'
import { EditorToolbar } from './EditorToolbar'
import { refusalText } from './FieldGroupPalette'
import { fieldSource, rowFieldAttributes } from './fieldSources'
import { importedFieldLabels } from './importedFieldLabels'
import { settleGrid } from './settleGrid'
import { useOverflowMeasure } from './useOverflowMeasure'

import 'react-grid-layout/css/styles.css'

const withoutGroup = (cell: Cell): Cell => {
  const { groupId: _drop, ...plain } = cell
  return plain
}

const TAB_KEY = 'editor.inspectorTab'

export function Editor({
  project,
  rows,
  busy,
  save,
  close,
  act,
  onDirty,
  targetLabel = tr('卡片'),
  presets = false,
  presetTools = false,
  panelKind,
  fromSaved,
  previewRow,
}: {
  project: Project
  rows: FolderRow[]
  busy: boolean
  act: (request: Request) => Promise<Response | undefined>
  save: (p: Project, preset?: { name: string; asNew: boolean }) => Promise<Project | undefined>
  close: () => void
  onDirty: (dirty: boolean) => void
  targetLabel?: string
  // Card layouts: their presets and the conversions that reach every card layout.
  presets?: boolean
  // R-363: only the preset tools (choose, add, copy, rename, delete), for templates kept as presets (book templates).
  presetTools?: boolean
  // R-452: the kind whose right panel is edited (its section of main visuals is the one shown).
  panelKind?: FolderKind
  // How a project saved elsewhere while editing (a field removal) maps back into what this editor shows.
  fromSaved?: (saved: Project) => Project
  // R-460: the folder the editor was opened for, previewed first.
  previewRow?: string
}) {
  const presetUi = presets || presetTools
  const labels = cellLabels()
  const hints = cellHints()

  useLocale()

  const [initial, setInitial] = useState(() =>
    presetUi ? presetDraft(project) : structuredClone(project)
  )
  const [draft, setDraft] = useState(() => structuredClone(initial))
  const [past, setPast] = useState<Project[]>([])
  const [future, setFuture] = useState<Project[]>([])
  const [selected, setSelected] = useState('')
  // R-460: the folder it was opened for, else (a right panel) the first folder of that kind, else the first one.
  const [previewId, setPreviewId] = useState<string | undefined>(
    () =>
      rows.find((r) => r.rowId === previewRow)?.rowId ??
      (panelKind
        ? rows.find((r) => effectiveKind(r, r.contents) === panelKind)?.rowId
        : undefined) ??
      rows[0]?.rowId
  )
  const [error, setError] = useState('')
  const { pending, spinning, runPending } = usePendingAction()
  const [tab, setTab] = useState<InspectorTab>(() => {
    try {
      const saved = localStorage.getItem(TAB_KEY)
      return saved === 'style' ? saved : 'content'
    } catch {
      return 'content'
    }
  })
  const [renaming, setRenaming] = useState<{ id: string; name: string }>()
  const [schemeAction, setSchemeAction] = useState<'new' | 'copy' | 'rename'>()
  const [schemeName, setSchemeName] = useState('')
  const [pendingPreset, setPendingPreset] = useState<string>()
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial)
  const [fieldDeletion, setFieldDeletion] = useState<FieldDeletionPreview>()

  useLayoutEffect(() => {
    onDirty(dirty)
    return () => onDirty(false)
  }, [dirty, onDirty])
  const { width, containerRef, mounted } = useContainerWidth()
  const dragGrab = useRef({ x: 0, y: 0 })
  // The grid removes its drop placeholder only when its own enter/leave count returns to zero, which misses when an
  // element entered mid-drag is moved or replaced (the placeholder itself moves). So the editor clears it whenever
  // the pointer is outside the canvas or the drag ends: a drop sent to the grid removes it, and is ignored here.
  const cancelGridDrop = useRef(false)
  const overGrid = useRef(false)
  const clearDropPlaceholder = () => {
    const grid = containerRef.current?.querySelector<HTMLElement>('.react-grid-layout')
    if (!grid) return
    cancelGridDrop.current = true
    try {
      grid.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true }))
    } finally {
      cancelGridDrop.current = false
    }
  }
  // While a drag is over the canvas, the empty canvas's template choices step aside so the whole canvas takes drops.
  const [dragOverCanvas, setDragOverCanvas] = useState(false)
  const trackGridPointer = (x: number, y: number) => {
    const rect = containerRef.current?.getBoundingClientRect()
    const inside = !!rect && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
    if (overGrid.current && !inside) clearDropPlaceholder()
    if (overGrid.current !== inside) setDragOverCanvas(inside)
    overGrid.current = inside
  }
  // The browser's own drag picture is positioned by the OS and can land away from the cursor, so it is replaced by
  // a transparent one and a copy of the item that follows the cursor with its middle under the pointer.
  const dragImage = (event: React.DragEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    dragGrab.current = { x: rect.width / 2, y: rect.height / 2 }
    const ghost = event.currentTarget.cloneNode(true) as HTMLElement
    const blank = document.createElement('canvas')
    blank.width = blank.height = 1
    event.dataTransfer.setDragImage(blank, 0, 0)
    ghost.classList.add('palette-drag-ghost')
    ghost.setAttribute('aria-hidden', 'true')
    Object.assign(ghost.style, { width: rect.width + 'px', height: rect.height + 'px' })
    const place = (x: number, y: number) => {
      ghost.style.left = x - rect.width / 2 + 'px'
      ghost.style.top = y - rect.height / 2 + 'px'
    }
    place(event.clientX, event.clientY)
    document.body.append(ghost)
    overGrid.current = false
    const move = (e: DragEvent) => {
      // Some drag events report 0,0 while leaving the window; keep the last known place.
      if (e.clientX || e.clientY) {
        place(e.clientX, e.clientY)
        if (e.type === 'dragover') trackGridPointer(e.clientX, e.clientY)
      }
    }
    // Leaving the window entirely: no more dragover arrives, so treat it as leaving the canvas.
    const leave = (e: DragEvent) => {
      if (!e.relatedTarget && overGrid.current) {
        overGrid.current = false
        setDragOverCanvas(false)
        clearDropPlaceholder()
      }
    }
    const end = (e: Event) => {
      // The drop sent to clear the placeholder is not the end of the drag.
      if (cancelGridDrop.current) return
      ghost.remove()
      for (const name of ['dragover', 'drag']) {
        document.removeEventListener(name, move as EventListener, true)
      }
      document.removeEventListener('dragleave', leave as EventListener, true)
      for (const name of ['dragend', 'drop']) document.removeEventListener(name, end, true)
      overGrid.current = false
      setDragOverCanvas(false)
      // A drag that ends anywhere but on the canvas (Esc, released outside) leaves no placeholder behind.
      if (e.type === 'dragend') clearDropPlaceholder()
    }
    for (const name of ['dragover', 'drag']) {
      document.addEventListener(name, move as EventListener, true)
    }
    document.addEventListener('dragleave', leave as EventListener, true)
    for (const name of ['dragend', 'drop']) document.addEventListener(name, end, true)
  }
  const gridPosition = useMemo(
    () => ({
      ...transformStrategy,
      calcDragPosition: (clientX: number, clientY: number, offsetX: number, offsetY: number) => {
        const grid = containerRef.current?.querySelector<HTMLElement>('.react-grid-layout')
        return grid
          ? localDragPosition(
              clientX,
              clientY,
              offsetX,
              offsetY,
              grid.getBoundingClientRect(),
              1,
              grid.scrollLeft,
              grid.scrollTop
            )
          : { left: 0, top: 0 }
      },
    }),
    [containerRef]
  )
  const extremePreview = useMemo(
    () =>
      previewId === EXTREME.sample
        ? samplePreviewRow(
            rows,
            draft.fieldBindings,
            {
              string: tr('範例文字'),
              tags: [tr('標籤一'), tr('標籤二'), tr('標籤三')],
              number: 4,
              date: new Date().toISOString().slice(0, 10),
              datetime: new Date().toISOString().slice(0, 10) + 'T12:00',
              boolean: true,
              url: 'https://example.com',
            },
            draft.fieldGroups
          )
        : previewId === EXTREME.longest || previewId === EXTREME.shortest
          ? extremePreviewRow(
              rows,
              draft.fieldBindings,
              previewId === EXTREME.longest ? 'longest' : 'shortest'
            )
          : undefined,
    [previewId, rows, draft.fieldBindings, draft.fieldGroups]
  )
  // Components whose content is cut off in the current preview (hidden overflow; scrolling cells are fine).
  const { overflowing, floatAt } = useOverflowMeasure(containerRef)
  const [moving, setMoving] = useState(false)
  const level = draft.cells
  const withLevel = (cells: Cell[]): Project => ({ ...draft, cells })
  const selectedCell = level.find((c) => c.cellId === selected)
  const preview = extremePreview ?? rows.find((r) => r.rowId === previewId)
  const hasContent = cellHasContent(selectedCell)
  // The last inspector tab is remembered for the next component and the next time the editor opens.
  const chooseTab = (next: InspectorTab) => {
    setTab(next)
    try {
      localStorage.setItem(TAB_KEY, next)
    } catch {
      // Storage may be unavailable; the tab is still remembered for this session.
    }
  }
  const renameError = (name: string, id: string) => {
    const alias = name.trim()
    if (!alias) return tr('請輸入欄位名稱')
    if (
      draft.fieldBindings.some(
        (f) => f.attributeId !== id && f.alias.toLocaleLowerCase() === alias.toLocaleLowerCase()
      )
    ) {
      return tr('已有同名欄位')
    }
    if (
      draft.fieldGroups?.some(
        (g) => g.name.trim().toLocaleLowerCase() === alias.toLocaleLowerCase()
      )
    ) {
      return tr('已有同名群組')
    }
    return ''
  }
  const applyRename = () => {
    if (!renaming || renameError(renaming.name, renaming.id)) return
    const alias = renaming.name.trim()
    change({
      ...draft,
      fieldBindings: draft.fieldBindings.map((f) =>
        f.attributeId === renaming.id ? { ...f, alias } : f
      ),
    })
    setRenaming(undefined)
  }
  const sources = useMemo(() => editorFields(rows, project.projectId), [rows, project.projectId])
  const attributes = useMemo(
    () => rowFieldAttributes(rows.filter((row) => row.projectId === project.projectId)),
    [rows, project.projectId]
  )
  const availableFields = sources.filter(
    (a) => !draft.fieldBindings.some((f) => f.attributeId === a.attributeId)
  )
  const change = (proposed: Project) => {
    // R-361: stored positions follow the grid's own settling, so removing a component leaves no empty rows on cards.
    const next = { ...proposed, cells: settleGrid(proposed.cells) }
    if (JSON.stringify(next) === JSON.stringify(draft)) return
    setPast([...past.slice(-49), structuredClone(draft)])
    setFuture([])
    setDraft(next)
  }
  const setFieldIds = (ids: string[], newSource?: string) => {
    const source = newSource ? availableFields.find((f) => f.attributeId === newSource) : undefined
    change({
      ...withLevel(
        level.map((c) =>
          c.cellId === selected
            ? {
                ...withoutGroup(c),
                attributeId: ids[0],
                fallbackIds: ids.length > 1 ? ids.slice(1) : undefined,
              }
            : c
        )
      ),
      fieldBindings: source
        ? withSourceBinding(draft.fieldBindings, {
            attributeId: source.attributeId,
            alias: source.key,
            type: source.type,
          })
        : draft.fieldBindings,
    })
  }
  // A field component shows a group instead (R-226), or an older one with fallback fields becomes a group.
  const setGroup = (groupId: string) => {
    const group = draft.fieldGroups?.find((g) => g.groupId === groupId)
    if (group) {
      change(withLevel(level.map((c) => (c.cellId === selected ? bindCellToGroup(c, group) : c))))
    }
  }
  // "Edit group" in the Content tab opens that group in the left panel (a new request each time).
  const [groupRequest, setGroupRequest] = useState<{ id: string; at: number }>()
  // "Edit options" in the Content tab opens the field's details in Manage fields.
  const [fieldRequest, setFieldRequest] = useState<{ id: string; at: number }>()
  const convertToGroup = () => {
    const cell = level.find((c) => c.cellId === selected)
    if (!cell?.attributeId) return
    const alias = draft.fieldBindings.find((f) => f.attributeId === cell.attributeId)?.alias ?? ''
    try {
      change(
        groupFromFallbacks(
          draft,
          cell.cellId,
          freeGroupName(draft, tr('{0} 群組', alias)),
          crypto.randomUUID()
        )
      )
      setError('')
    } catch (reason) {
      setError(refusalText(reason instanceof Error ? reason.message : String(reason)))
    }
  }
  const updateCell = (update: Partial<Cell>) =>
    change(withLevel(level.map((c) => (c.cellId === selected ? { ...c, ...update } : c))))
  const layoutChange = (layout: Layout) => {
    change(
      withLevel(
        level.map((c) => {
          const item = layout.find((l) => l.i === c.cellId)
          return item ? { ...c, grid: { x: item.x, y: item.y, w: item.w, h: item.h } } : c
        })
      )
    )
  }
  // A folder-record field used for the first time becomes a project field: unique alias, enum options from the data.
  const withSourceBinding = (
    bindings: Project['fieldBindings'],
    source: Project['fieldBindings'][number]
  ) => {
    if (bindings.some((f) => f.attributeId === source.attributeId)) return bindings
    // A website field gets its plain name and site, e.g. TITLE_ORIGINAL → "Original title (E-Hentai)" (R-236);
    // other fields keep their key.
    const plain = source.alias ? importedFieldLabels()[source.alias] : undefined
    const site = fieldSource(source.attributeId, attributes)
    const base = plain
      ? site === tr('自建')
        ? plain
        : tr('{0}（{1}）', plain, site)
      : source.alias || tr('欄位')
    let alias = base
    let i = 2
    const taken = (name: string) =>
      bindings.some((f) => f.alias.toLocaleLowerCase() === name.toLocaleLowerCase()) ||
      !!draft.fieldGroups?.some(
        (g) => g.name.trim().toLocaleLowerCase() === name.trim().toLocaleLowerCase()
      )
    while (taken(alias)) alias = base + '_' + i++
    return [
      ...bindings,
      {
        ...source,
        alias,
        ...(source.type === 'enum' && !source.options
          ? {
              options: [
                ...new Set(
                  rows
                    .map(
                      (row) =>
                        row.record?.projectOverrides[project.projectId]?.find(
                          (attribute) => attribute.attributeId === source.attributeId
                        )?.value ??
                        row.record?.attributes.find(
                          (attribute) => attribute.attributeId === source.attributeId
                        )?.value
                    )
                    .filter(
                      (value): value is string =>
                        typeof value === 'string' && value.length > 0 && value.length <= 100
                    )
                ),
              ],
            }
          : {}),
      },
    ]
  }
  // Starting points for an empty card: the cells are ordinary ones and can be changed freely afterwards.
  const startFrom = (template: 'simple' | 'fields' | 'game') => {
    const next = { ...draft, cells: buildStarterCells(template) }
    change(template === 'fields' ? addCommonFields(next, commonFieldNames()) : next)
    setSelected('')
  }
  const add = (
    kind: CellKind,
    grid?: Cell['grid'],
    layout?: Layout,
    source?: Project['fieldBindings'][number],
    groupId?: string
  ) => {
    // R-409: a palette row may name a system-info component with its setting ("system-info:playTime").
    const [base, setting] = String(kind).split(':') as [CellKind, Cell['systemInfo']?]
    kind = base
    // A group goes on the card as a component showing it, bound to its first member.
    const group = groupId ? draft.fieldGroups?.find((g) => g.groupId === groupId) : undefined
    if (groupId && !group) {
      setError(tr('這個欄位已改過或格式不合，請重新選一個'))
      return
    }
    if (group) source = draft.fieldBindings.find((f) => f.attributeId === group.memberIds[0])
    if (source && source.type !== cellType(kind)) {
      setError(tr('欄位與組件的格式不符'))
      return
    }
    if (draft.cells.length >= 50) {
      setError(tr('每張卡片最多放 50 個組件'))
      return
    }
    const cells = level.map((c) => {
      const moved = layout?.find((l) => l.i === c.cellId)
      return moved ? { ...c, grid: { x: moved.x, y: moved.y, w: moved.w, h: moved.h } } : c
    })
    const y = Math.max(0, ...cells.map((c) => c.grid.y + c.grid.h))
    let bindings = draft.fieldBindings
    let attributeId = source?.attributeId
    if (source) bindings = withSourceBinding(bindings, source)
    attributeId ??= bindings.find((f) => f.type === cellType(kind))?.attributeId
    if (isFieldKind(kind) && !attributeId) {
      attributeId = crypto.randomUUID()
      let alias = cellType(kind)
      let i = 2
      while (
        bindings.some((f) => f.alias.toLowerCase() === alias.toLowerCase()) ||
        draft.fieldGroups?.some((g) => g.name.trim().toLowerCase() === alias.toLowerCase())
      ) {
        alias = `${cellType(kind)}_${i++}`
      }
      bindings = [...bindings, { attributeId, alias, type: cellType(kind) }]
    }
    if (kind === 'image') attributeId = crypto.randomUUID()
    const cell: Cell = {
      cellId: crypto.randomUUID(),
      kind,
      ...(isFieldKind(kind) || kind === 'image' ? { attributeId } : {}),
      // R-409: a new image component shows the folder cover until a picture is chosen for the folder.
      ...(kind === 'image' ? { imageCover: true } : {}),
      ...(kind === 'system-info' && setting ? { systemInfo: setting } : {}),
      ...(group ? { groupId: group.groupId } : {}),
      grid: grid ?? {
        x: 0,
        y,
        w: 12,
        h: kind === 'image' ? 3 : 1,
      },
      style: { textColor: '#e4e6e8', backgroundColor: 'transparent' }, // fixed: the person's to change
    }
    if (cell.grid.y + cell.grid.h > 100) {
      setError(tr('畫布沒有空間，請先移動或刪除組件'))
      return
    }
    change({ ...withLevel([...cells, cell]), fieldBindings: bindings })
    setSelected(cell.cellId)
    setError('')
  }
  // A copy goes under the last component, with its own image slot if it is an image.
  const duplicateSelected = () => {
    if (!selected || busy) return
    const result = duplicateCell(level, selected)
    if ('error' in result) {
      if (result.error === 'limit') setError(tr('每張卡片最多放 50 個組件'))
      else if (result.error === 'overflow') setError(tr('畫布沒有空間，請先移動或刪除組件'))
      return
    }
    change(withLevel(result.cells))
    setSelected(result.added.cellId)
    setError('')
  }
  const removeSelected = () => {
    if (!selected || busy) return
    change(withLevel(removeCell(level, selected)))
    setSelected('')
  }
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        selected &&
        !event.defaultPrevented &&
        !(event.target as HTMLElement)?.closest(
          'input,textarea,select,[role="combobox"],[role="menu"],.mantine-Modal-content'
        )
      ) {
        setSelected('')
        return
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [selected])
  const undo = past.length
    ? () => {
        setFuture([draft, ...future])
        setDraft(past.at(-1)!)
        setPast(past.slice(0, -1))
      }
    : undefined
  const redo = future.length
    ? () => {
        setPast([...past, draft])
        setDraft(future[0])
        setFuture(future.slice(1))
      }
    : undefined
  const saveAndClose = () =>
    void runPending('save', async () => {
      if (await save(presetUi ? syncPresetDraft(draft) : draft)) close()
    })
  // Ctrl+S saves and goes on editing, with the number of the record just written: the next save is refused with an
  // older one. Undo starts again from here: a save also settles things the draft does not hold (the default layout,
  // the rules of the panel), which an undone step would not bring back.
  const saveAndStay = () =>
    void runPending('save', async () => {
      const kept = presetUi ? syncPresetDraft(draft) : draft
      const saved = await save(kept)
      if (!saved) return
      const now = (project: Project): Project => ({
        ...project,
        revision: saved.revision,
        savedSearches: saved.savedSearches,
      })
      setInitial(now(kept))
      setDraft((current) => now(current === draft ? kept : current))
      setPast([])
      setFuture([])
    })
  const latestSave = useRef(saveAndStay)
  latestSave.current = saveAndStay
  // Pressed while typing: some names are only taken over when their box is left, so it is left and entered again.
  const saveTyped = () => {
    const box = document.activeElement
    if (box instanceof HTMLInputElement || box instanceof HTMLTextAreaElement) {
      flushSync(() => box.blur())
      box.focus({ preventScroll: true })
    }
    latestSave.current()
  }
  const editorKeys: Parameters<typeof usePageShortcuts>[1] = {
    'edit.save': busy ? undefined : saveTyped,
    'edit.undo': busy ? undefined : undo,
    'edit.redo': busy ? undefined : redo,
    'edit.copy': selected && !busy ? duplicateSelected : undefined,
    'edit.remove': selected && !busy ? removeSelected : undefined,
  }
  usePageShortcuts('editor', editorKeys, ['edit.save'])
  const switchTo = (id: string) => {
    const current = draft.layoutPresets?.find((preset) => preset.id === draft.activeLayoutId)
    if (current && JSON.stringify(current.cells) !== JSON.stringify(draft.cells)) {
      setPendingPreset(id)
      return
    }
    change(selectPreset(draft, id))
  }
  const applyScheme = () => {
    try {
      change(
        schemeAction === 'rename'
          ? renamePreset(draft, schemeName)
          : addPreset(draft, schemeName, crypto.randomUUID(), schemeAction === 'copy')
      )
      setSchemeAction(undefined)
      setError('')
    } catch (reason) {
      setError(String(reason))
    }
  }
  // Previous / next folder; from an extreme preview (not a folder) it starts at the first or last folder.
  const step = (delta: number) => {
    if (!rows.length) return
    const at = rows.findIndex((r) => r.rowId === previewId)
    const next =
      at < 0 ? (delta > 0 ? 0 : rows.length - 1) : (at + delta + rows.length) % rows.length
    setPreviewId(rows[next].rowId)
  }
  const leave = () => {
    if (!dirty || window.confirm(tr('放棄尚未保存的版面變更？'))) close()
  }
  return (
    <section className="editor-page">
      <EditorToolbar
        leave={leave}
        dirty={dirty}
        project={project}
        targetLabel={targetLabel}
        presetUi={presetUi}
        draft={draft}
        switchTo={switchTo}
        panelKind={panelKind}
        change={change}
        setSelected={setSelected}
        setSchemeName={setSchemeName}
        setSchemeAction={setSchemeAction}
        rows={rows}
        step={step}
        previewId={previewId}
        setPreviewId={setPreviewId}
        undo={undo}
        redo={redo}
        spinning={spinning}
        busy={busy}
        pending={pending}
        save={saveAndClose}
      />
      <EditorDialogs
        fieldDeletion={fieldDeletion}
        busy={busy}
        setFieldDeletion={setFieldDeletion}
        spinning={spinning}
        pending={pending}
        runPending={runPending}
        act={act}
        project={project}
        fromSaved={fromSaved}
        presetUi={presetUi}
        setDraft={setDraft}
        setInitial={setInitial}
        setPast={setPast}
        setFuture={setFuture}
        setSelected={setSelected}
        schemeAction={schemeAction}
        setSchemeAction={setSchemeAction}
        error={error}
        schemeName={schemeName}
        setSchemeName={setSchemeName}
        applyScheme={applyScheme}
        pendingPreset={pendingPreset}
        setPendingPreset={setPendingPreset}
        draft={draft}
        save={save}
        change={change}
        renaming={renaming}
        setRenaming={setRenaming}
        applyRename={applyRename}
        renameError={renameError}
      />
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="editor">
        <EditorPalette
          project={project}
          draft={draft}
          busy={busy}
          dirty={dirty}
          hints={hints}
          labels={labels}
          sources={sources}
          availableFields={availableFields}
          attributes={attributes}
          bindSource={withSourceBinding}
          groupRequest={groupRequest}
          fieldRequest={fieldRequest}
          rows={rows.filter((row) => row.projectId === project.projectId)}
          panel={presetTools}
          panelKind={panelKind}
          reference={(source) =>
            change({ ...draft, fieldBindings: withSourceBinding(draft.fieldBindings, source) })
          }
          preview={preview}
          hasGames={rows.some(isGameFolder) || draft.cells.some((c) => c.kind === 'game-launch')}
          dragImage={dragImage}
          act={act}
          add={add}
          change={change}
          setError={setError}
          setFieldDeletion={setFieldDeletion}
          setRenaming={setRenaming}
          values={(attributeId) =>
            rows
              .filter((row) => row.projectId === project.projectId)
              .map((row) => fieldValue(row, attributeId))
              .filter((value) => value != null)
          }
          cardEditor={presets}
        />
        <EditorCanvas
          setSelected={setSelected}
          previewId={previewId}
          selectedCell={selectedCell}
          overflowing={overflowing}
          updateCell={updateCell}
          level={level}
          containerRef={containerRef}
          dragOverCanvas={dragOverCanvas}
          startFrom={startFrom}
          add={add}
          mounted={mounted}
          gridPosition={gridPosition}
          width={width}
          dragGrab={dragGrab}
          cancelGridDrop={cancelGridDrop}
          draft={draft}
          availableFields={availableFields}
          setError={setError}
          labels={labels}
          setMoving={setMoving}
          layoutChange={layoutChange}
          selected={selected}
          preview={preview}
          floatAt={floatAt}
          moving={moving}
          duplicateSelected={duplicateSelected}
          removeSelected={removeSelected}
        />
        <EditorInspector
          selectedCell={selectedCell}
          draft={draft}
          preview={preview}
          fieldSources={availableFields.filter((f) => !f.conflict)}
          attributes={attributes}
          setFieldIds={setFieldIds}
          setGroup={setGroup}
          convertToGroup={convertToGroup}
          openGroup={(id) => setGroupRequest({ id, at: Date.now() })}
          hasNamespaces={
            !!selectedCell &&
            selectedCell.kind === 'field-tags' &&
            rows.some((row) =>
              cellFieldIds(selectedCell, draft).some((id) => {
                const value = id ? fieldValue(row, id) : undefined
                return (
                  Array.isArray(value) &&
                  value.some((tag) => typeof tag === 'string' && /^[^:\s]+:\S/.test(tag))
                )
              })
            )
          }
          showSample={
            selectedCell &&
            previewId !== EXTREME.sample &&
            isFieldKind(selectedCell.kind) &&
            !rows.some((row) =>
              cellFieldIds(selectedCell, draft).some((id) => !!id && isFilled(fieldValue(row, id)))
            )
              ? () => setPreviewId(EXTREME.sample)
              : undefined
          }
          hasContent={hasContent}
          hints={hints}
          labels={labels}
          tab={tab}
          setTab={chooseTab}
          openFieldSettings={(id) => setFieldRequest({ id, at: Date.now() })}
          change={change}
          updateCell={updateCell}
          cells={level}
          overflowing={overflowing}
          selectCell={setSelected}
          setRenaming={setRenaming}
        />
      </div>
    </section>
  )
}
