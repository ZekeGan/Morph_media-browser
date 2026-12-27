import { Button, Group, Stack, Text } from '@mantine/core'
import { type Dispatch, type RefObject, type SetStateAction, useEffect } from 'react'
import GridLayout, { type Layout, type Position } from 'react-grid-layout'

import type { EditorField } from '../../shared/layouts'
import type { Cell, CellKind, FolderRow, Project } from '../../shared/model'

import { CellContent } from '../cells/Card'
import { cellColors } from '../cells/cellStyle'
import { Icon } from '../common/icons'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr } from '../i18n'
import { EXTREME } from './editorOps'

// R-735: react-grid-layout names its resize handles in English. A handle of our own (resizeConfig.handleComponent) would
// lose the arrow-key resizing, which only the library's handle has, so its names are rewritten as they appear.
function useResizeHandleNames(canvasRef: RefObject<HTMLDivElement | null>, name: string) {
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const rename = () => {
      for (const handle of canvas.querySelectorAll('.react-resizable-handle')) {
        handle.setAttribute('aria-label', name)
        // "6 by 1" is the spoken value; written only when it changes, as writing it calls this again.
        const size = handle.getAttribute('aria-valuetext')
        if (size?.includes(' by ')) {
          handle.setAttribute('aria-valuetext', size.replace(' by ', ' × '))
        }
      }
    }
    rename()
    const observer = new MutationObserver(rename)
    // The grid draws and resizes its items by itself, without this component rendering again.
    observer.observe(canvas, {
      subtree: true,
      childList: true,
      attributeFilter: ['aria-valuetext'],
    })
    return () => observer.disconnect()
  }, [canvasRef, name])
}

// The grid the cells are placed on, its empty state and the buttons floating at the selected cell.
export function EditorCanvas({
  setSelected,
  previewId,
  selectedCell,
  overflowing,
  updateCell,
  level,
  containerRef,
  dragOverCanvas,
  startFrom,
  add,
  mounted,
  gridPosition,
  width,
  dragGrab,
  cancelGridDrop,
  draft,
  availableFields,
  setError,
  labels,
  setMoving,
  layoutChange,
  selected,
  preview,
  floatAt,
  moving,
  duplicateSelected,
  removeSelected,
}: {
  setSelected: Dispatch<SetStateAction<string>>
  previewId: string | undefined
  selectedCell: Cell | undefined
  overflowing: string[]
  updateCell: (update: Partial<Cell>) => void
  level: Cell[]
  containerRef: RefObject<HTMLDivElement | null>
  dragOverCanvas: boolean
  startFrom: (template: 'simple' | 'fields' | 'game') => void
  add: (
    kind: CellKind,
    grid?: Cell['grid'],
    layout?: Layout,
    source?: Project['fieldBindings'][number],
    groupId?: string
  ) => void
  mounted: boolean
  gridPosition: {
    calcDragPosition: (
      clientX: number,
      clientY: number,
      offsetX: number,
      offsetY: number
    ) => { left: number; top: number }
    type: 'transform' | 'absolute'
    scale: number
    calcStyle(pos: Position): React.CSSProperties
  }
  width: number
  dragGrab: RefObject<{ x: number; y: number }>
  cancelGridDrop: RefObject<boolean>
  draft: Project
  availableFields: EditorField[]
  setError: Dispatch<SetStateAction<string>>
  labels: Record<CellKind, string>
  setMoving: Dispatch<SetStateAction<boolean>>
  layoutChange: (layout: Layout) => void
  selected: string
  preview: FolderRow | undefined
  floatAt: { left: number; top: number } | undefined
  moving: boolean
  duplicateSelected: () => void
  removeSelected: () => void
}) {
  useResizeHandleNames(containerRef, tr('調整組件大小'))
  return (
    <main
      className="canvas-wrap"
      onClick={(event) => {
        // A click on the empty canvas (not on a component or a control) deselects, showing the whole card.
        if (
          !(event.target as HTMLElement).closest(
            '.editor-cell, .cell-float-toolbar, .canvas-status, button, input'
          )
        ) {
          setSelected('')
        }
      }}
    >
      {previewId === EXTREME.sample && (
        <div className="canvas-sample-note">
          <Icon name="eye" size={14} />
          {tr('範例資料：沒有值的欄位以示意值顯示，不是真實資料')}
        </div>
      )}
      <div className="canvas-status" role="status">
        {selectedCell && overflowing.includes(selectedCell.cellId) ? (
          <div className="cell-overflow-fix">
            <Icon name="flag" size={14} />
            <span>
              {selectedCell.kind === 'image'
                ? tr('這張圖片在預覽中被裁切')
                : tr('這個組件的內容在預覽中被截掉')}
            </span>
            {selectedCell.kind === 'image' ? (
              <>
                <Button
                  size="compact-xs"
                  variant="default"
                  onClick={() => updateCell({ imageFit: 'contain' })}
                >
                  {tr('完整顯示')}
                </Button>
                <Button
                  size="compact-xs"
                  variant="default"
                  onClick={() => updateCell({ imageFit: 'blur' })}
                >
                  {tr('模糊填滿')}
                </Button>
              </>
            ) : (
              <>
                {['name', 'path', 'field-text'].includes(selectedCell.kind) &&
                  !selectedCell.wrap &&
                  !selectedCell.scroll && (
                    <Button
                      size="compact-xs"
                      variant="default"
                      onClick={() => updateCell({ wrap: true })}
                    >
                      {tr('換行')}
                    </Button>
                  )}
                {['field-text', 'field-tags', 'static-text'].includes(selectedCell.kind) &&
                  !selectedCell.scroll && (
                    <Button
                      size="compact-xs"
                      variant="default"
                      onClick={() => updateCell({ scroll: true })}
                    >
                      {tr('內容多時可捲動')}
                    </Button>
                  )}
                {selectedCell.grid.y + selectedCell.grid.h < 100 && (
                  <Button
                    size="compact-xs"
                    variant="default"
                    onClick={() =>
                      updateCell({ grid: { ...selectedCell.grid, h: selectedCell.grid.h + 1 } })
                    }
                  >
                    {tr('加高一格')}
                  </Button>
                )}
              </>
            )}
          </div>
        ) : overflowing.length ? (
          <span className="canvas-status-warn">
            <Icon name="flag" size={14} />
            {tr('{0} 個組件在預覽中被截掉（橘框），點選組件可快速處理', overflowing.length)}
          </span>
        ) : level.length ? (
          <span className="canvas-status-ok">
            <Icon name="check" size={14} />
            {tr('預覽中沒有內容被截掉')}
          </span>
        ) : null}
      </div>
      <div ref={containerRef as React.RefObject<HTMLDivElement>} className="canvas">
        {!level.length && (
          <Stack
            gap={10}
            align="center"
            className={'canvas-empty' + (dragOverCanvas ? ' stepped-aside' : '')}
          >
            <Text fw={600}>{tr('從範本開始')}</Text>
            <Group gap="sm" justify="center">
              {(
                [
                  ['simple', tr('簡潔'), tr('名稱、路徑、開啟資料夾')],
                  ['fields', tr('加入評分與標籤'), tr('名稱、路徑，再加評分、標籤、狀態、備註')],
                  ['game', tr('遊戲卡片'), tr('封面、名稱、啟動遊戲')],
                ] as const
              ).map(([id, title, hint]) => (
                <button
                  type="button"
                  key={id}
                  className="template-card"
                  onClick={() => startFrom(id)}
                >
                  <strong>{title}</strong>
                  <small>{hint}</small>
                </button>
              ))}
            </Group>
            <Button variant="subtle" size="compact-sm" onClick={() => add('static-text')}>
              {tr('加入第一個組件')}
            </Button>
            <Text size="xs" c="dimmed">
              {tr('或從左側把組件、欄位拖進這裡')}
            </Text>
          </Stack>
        )}
        {mounted && (
          <GridLayout
            positionStrategy={gridPosition}
            width={width}
            style={{ minHeight: 320 }}
            layout={level.map((c) => ({
              i: c.cellId,
              ...c.grid,
              ...(c.kind === 'spacer'
                ? { static: true, isDraggable: true, isResizable: true }
                : {}),
            }))}
            gridConfig={{
              cols: 12,
              rowHeight: 42,
              maxRows: 100,
              margin: [4, 4],
              containerPadding: [0, 0],
            }}
            dropConfig={{
              enabled: true,
              defaultItem: { w: 6, h: 1 },
              onDragOver: () => ({
                dragOffsetX: (width / 2 - 2) / 2 - dragGrab.current.x,
                dragOffsetY: 21 - dragGrab.current.y,
              }),
            }}
            onDrop={(layout, item, event) => {
              if (cancelGridDrop.current) return
              const transfer = (event as DragEvent).dataTransfer
              const kind = transfer?.getData('text/plain') as CellKind
              const id = transfer?.getData('application/x-media-viewer-field')
              const groupId = transfer?.getData('application/x-media-viewer-group') || undefined
              const source = id
                ? (draft.fieldBindings.find((f) => f.attributeId === id) ??
                  availableFields
                    .filter((f) => !f.conflict)
                    .map((f) => ({ attributeId: f.attributeId, alias: f.key, type: f.type }))
                    .find((f) => f.attributeId === id))
                : undefined
              if (id && !source) {
                setError(tr('這個欄位已改過或格式不合，請重新選一個'))
                return
              }
              // A palette row may carry a preset ("system-info:albumName"); add() splits it. Only the
              // palette's own rows may (R-453), so text dragged in from elsewhere cannot name a setting.
              const preset =
                String(kind).startsWith('system-info:') &&
                !!transfer?.types.includes('application/x-media-viewer-component')
              if (!(kind in labels) && !preset) return
              if (item) {
                add(kind, { x: item.x, y: item.y, w: item.w, h: item.h }, layout, source, groupId)
                return
              }
              // A quick throw can drop before the grid has rendered its placeholder (it is added on dragover
              // through state), and the grid then reports no item. Place it under the pointer ourselves.
              const grid = containerRef.current
                ?.querySelector<HTMLElement>('.react-grid-layout')
                ?.getBoundingClientRect()
              const drop = event as DragEvent
              if (!grid) {
                add(kind, undefined, layout, source, groupId)
                return
              }
              const column = (width - 4 * 11) / 12
              const w = 6
              const left = drop.clientX - grid.left - (column * w + 4 * (w - 1)) / 2
              const x = Math.min(12 - w, Math.max(0, Math.round(left / (column + 4))))
              const y = Math.max(0, Math.round((drop.clientY - grid.top - 21) / (42 + 4)))
              add(kind, { x, y, w, h: 1 }, layout, source, groupId)
            }}
            onDragStart={() => setMoving(true)}
            onResizeStart={() => setMoving(true)}
            onDragStop={(layout) => {
              setMoving(false)
              layoutChange(layout)
            }}
            onResizeStop={(layout) => {
              setMoving(false)
              layoutChange(layout)
            }}
          >
            {level.map((cell) => (
              <div
                key={cell.cellId}
                onDragStart={(event) => event.preventDefault()}
                data-cell-id={cell.cellId}
                title={overflowing.includes(cell.cellId) ? tr('內容被截掉') : undefined}
                className={`editor-cell ${selected === cell.cellId ? 'selected' : ''} ${overflowing.includes(cell.cellId) ? 'cell-overflow' : ''}`}
                style={{
                  ...cellColors(cell),
                  ...(cell.kind === 'image' && cell.imageBleed ? { padding: '0px' } : {}),
                }}
                tabIndex={0}
                onFocus={() => setSelected(cell.cellId)}
                onClick={() => setSelected(cell.cellId)}
              >
                <CellContent cell={cell} row={preview} project={draft} preview />
              </div>
            ))}
          </GridLayout>
        )}
        {selectedCell && floatAt && !moving && (
          <div
            className="cell-float-toolbar"
            role="toolbar"
            aria-label={tr('組件操作')}
            style={{ left: floatAt.left, top: floatAt.top }}
          >
            <TipIconButton
              label={tr('複製組件') + ' (Ctrl+D)'}
              size={24}
              variant="subtle"
              aria-label={tr('複製組件')}
              onClick={duplicateSelected}
            >
              <Icon name="copy" size={14} />
            </TipIconButton>
            <TipIconButton
              label={tr('移除組件') + ' (Delete)'}
              size={24}
              variant="subtle"
              color="red"
              aria-label={tr('移除組件')}
              onClick={removeSelected}
            >
              <Icon name="close" size={14} />
            </TipIconButton>
          </div>
        )}
      </div>
    </main>
  )
}
