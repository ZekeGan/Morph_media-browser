import {
  Background,
  ControlButton,
  Controls,
  Handle,
  MiniMap,
  type Node,
  Position,
  ReactFlow,
  type ReactFlowInstance,
} from '@xyflow/react'
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import { defaultTreeCollapsed, pathKey, treeStructure, visibleTreeRows } from '../../shared/browse'
import { cardChoice } from '../../shared/layouts'
import type { FolderRow, Project } from '../../shared/model'

import { Icon } from '../common/icons'
import { MOTION } from '../common/motion'
import { BoundaryFlag } from '../game/BoundaryFlag'
import { t as tr, useLocale } from '../i18n'
import { type Direction, neighbour } from './arrowSelect'
import { KindIcon } from './folderKind'
import { TREE_CARD_WIDTH, treeCardHeight, TreeCardNode } from './TreeCardNode'
import {
  computeLeftTreeLayout,
  computeRadialLayout,
  LEAF_GROUP_PREFIX,
  type TreeLayoutMode,
} from './TreeViewLayout'

import '@xyflow/react/dist/style.css'

const EXPAND_ALL_CONFIRM_THRESHOLD = 300

// R-607: non-interactive decorative container framing packed leaf nodes so a single edge connects parent → grid.
function TreeLeafGroupNode({ data }: { data: { count: number } }) {
  return (
    <div className="tree-leaf-group" aria-hidden="true">
      <Handle type="target" position={Position.Left} />
      <span className="tree-leaf-group-badge">{data.count}</span>
    </div>
  )
}

// R-466, R-607: custom node types (defined once, so React Flow does not re-create them each render).
const nodeTypes = { card: TreeCardNode, leafGroup: TreeLeafGroupNode }
import type { BrowseState } from '../../shared/explorer'

interface Props {
  rows: FolderRow[]
  selected?: string
  focusId?: string
  collapsed?: string[]
  onCollapsed: (ids: string[]) => void
  onSelect: (id: string) => void
  // R-714: filled by the tree with what an arrow key does; `onArrow` selects the folder it leads to.
  move?: RefObject<((direction: Direction) => void) | undefined>
  onArrow?: (id: string) => void
  onOpen: (id: string) => void
  // R-535: the folder's short menu, at a point of the window.
  onMenu: (id: string, x: number, y: number) => void
  viewport?: BrowseState['viewport']
  save: (v: NonNullable<BrowseState['viewport']>) => void
  // R-466: draw each node as its card (the card layout the folder uses), sized by that layout.
  // The card itself is drawn by the caller: importing the card here would split its styles into a chunk of their own
  // and change the order the app's styles apply in.
  cards?: {
    project: Project
    isWork: (rowId: string) => boolean
    card: (row: FolderRow, open: () => void) => ReactNode
  }
}

export default function Tree({
  rows,
  selected,
  focusId,
  collapsed,
  onCollapsed,
  onSelect,
  move,
  onArrow,
  onOpen,
  onMenu,
  viewport,
  save,
  cards,
}: Props) {
  const locale = useLocale()

  const defaults = useMemo(() => defaultTreeCollapsed(rows), [rows])
  const closed = collapsed ?? defaults
  const structure = useMemo(() => treeStructure(rows), [rows])
  const visible = useMemo(() => visibleTreeRows(rows, closed), [rows, closed])
  const actions = useRef({ onOpen, onMenu, onCollapsed, closed })
  actions.current = { onOpen, onMenu, onCollapsed, closed }
  const canvas = useRef<HTMLDivElement>(null)
  const [initialView, setInitialView] = useState(viewport)
  const [flow, setFlow] = useState<ReactFlowInstance>()
  const [layoutMode, setLayoutMode] = useState<TreeLayoutMode>('tree')
  const [confirmExpandAll, setConfirmExpandAll] = useState(false)
  const lastFocus = useRef<string | undefined>(undefined)
  const prevLayoutMode = useRef<TreeLayoutMode>('tree')
  const { nodes, edges } = useMemo(() => {
    const closedIds = new Set(closed)
    const cellW = cards ? TREE_CARD_WIDTH : 240
    // R-608: in card-node mode, keep the project root (depth === 1) as a clean compact node unless it has an explicit own card layout.
    const useCardNode = (row: FolderRow) =>
      !!cards &&
      (row.depth > 1 || cardChoice(cards.project, row, cards.isWork(row.rowId)).source === 'folder')
    // Each node's size: the fixed label, or the card's width and the height of its card layout.
    const sizes = new Map(
      visible.map((row) => [
        row.rowId,
        useCardNode(row)
          ? {
              width: TREE_CARD_WIDTH,
              height: treeCardHeight(cards!.project, row, cards!.isWork(row.rowId)),
            }
          : { width: 240, height: 76 },
      ])
    )
    const laid =
      layoutMode === 'radial'
        ? computeRadialLayout(visible, sizes)
        : computeLeftTreeLayout(visible, sizes, cellW)

    const groupNodes: Node[] = laid.groups.map((group) => ({
      id: group.id,
      type: 'leafGroup',
      initialWidth: group.width,
      initialHeight: group.height,
      position: { x: group.x, y: group.y },
      targetPosition: 'left' as Node['targetPosition'],
      selectable: false,
      focusable: false,
      zIndex: -1,
      data: { count: group.count },
      style: { width: group.width, height: group.height, pointerEvents: 'none' },
    }))

    const rowNodes: Node[] = visible.map((r) => {
      const size = sizes.get(r.rowId)!
      const position = laid.positions.get(r.rowId) ?? { x: 0, y: 0 }
      const packed = laid.packedIds.has(r.rowId)
      const count = structure.children.get(r.rowId)?.length ?? 0
      const isClosed = closedIds.has(r.rowId)
      // The branch toggle, on the label and (R-466) on a card node.
      const toggle = count > 0 && (
        <button
          className="tree-branch-toggle nodrag nopan"
          aria-label={(isClosed ? tr('展開 ') : tr('收合 ')) + r.name + tr(' 子資料夾')}
          aria-expanded={!isClosed}
          title={isClosed ? tr('展開子資料夾') : tr('收合子資料夾')}
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            const current = actions.current
            current.onCollapsed(
              current.closed.includes(r.rowId)
                ? current.closed.filter((id) => id !== r.rowId)
                : [...current.closed, r.rowId]
            )
          }}
        >
          <Icon name={isClosed ? 'chevron-right' : 'chevron-down'} size={15} />
        </button>
      )
      return {
        id: r.rowId,
        ...(packed ? { className: 'tree-leaf-item' } : {}),
        initialWidth: size.width,
        initialHeight: size.height,
        position,
        sourcePosition: 'right' as Node['sourcePosition'],
        targetPosition: 'left' as Node['targetPosition'],
        selected: false,
        data: {
          toggle,
          label: (
            <div className="tree-node-label">
              <div
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    actions.current.onOpen(r.rowId)
                  }
                  if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
                    e.preventDefault()
                    const box = e.currentTarget.getBoundingClientRect()
                    actions.current.onMenu(r.rowId, box.left + 12, box.top + 12)
                  }
                }}
              >
                <strong className="tree-node-title">
                  <KindIcon row={r} size={18} />
                  {r.name}
                </strong>
                <small>
                  {r.structural ? (
                    tr('結構祖先')
                  ) : r.boundary ? (
                    // R-761: a game says its level like its siblings, beside the shield.
                    <>
                      {tr('第 {0} 層', r.depth)}
                      <BoundaryFlag detail={tr('內部未納管')} />
                    </>
                  ) : r.readonly ? (
                    tr('唯讀')
                  ) : (
                    tr('第 {0} 層', r.depth)
                  )}
                  {count ? ' · ' + count + tr(' 個子資料夾') : ''}
                </small>
              </div>
              {toggle}
            </div>
          ),
        },
        style: { width: size.width, height: size.height, opacity: r.structural ? 0.4 : 1 },
      }
    })
    if (cards) {
      rowNodes.forEach((node, i) => {
        if (!useCardNode(visible[i])) return
        node.type = 'card'
        node.data = {
          card: cards.card(visible[i], () => actions.current.onOpen(visible[i].rowId)),
          toggle: node.data.toggle,
        }
      })
    }
    return { nodes: [...groupNodes, ...rowNodes], edges: laid.edges }
  }, [visible, structure, closed, locale, cards, layoutMode])
  // R-801: React Flow draws a node again when it gets a new object for it, so only the selected one is new.
  const shownNodes = useMemo(
    () => nodes.map((node) => (node.id === selected ? { ...node, selected: true } : node)),
    [nodes, selected]
  )

  // R-714: right opens a folder and goes into it, left goes back to the folder around it; both also cross a block of
  // folders packed side by side. Up and down go to the nearest folder above or below.
  const boxes = useMemo(
    () =>
      nodes
        .filter((node) => node.type !== 'leafGroup')
        .map((node) => ({
          id: node.id,
          left: node.position.x,
          top: node.position.y,
          right: node.position.x + (node.initialWidth ?? 240),
          bottom: node.position.y + (node.initialHeight ?? 76),
        })),
    [nodes]
  )
  const parents = useMemo(
    () =>
      new Map(
        [...structure.children].flatMap(([id, inner]) =>
          inner.map((row) => [row.rowId, id] as const)
        )
      ),
    [structure]
  )
  const goTo = (id: string) => {
    onArrow?.(id)
    const box = boxes.find((item) => item.id === id)
    const view = flow?.getViewport()
    if (flow && box && view && canvas.current) {
      const inside =
        box.left * view.zoom + view.x >= 0 &&
        box.top * view.zoom + view.y >= 48 &&
        box.right * view.zoom + view.x <= canvas.current.clientWidth &&
        box.bottom * view.zoom + view.y <= canvas.current.clientHeight
      if (!inside) {
        void flow.setCenter((box.left + box.right) / 2, (box.top + box.bottom) / 2, {
          zoom: view.zoom,
          duration: 0,
        })
      }
    }
    // Enter then opens it.
    requestAnimationFrame(() =>
      canvas.current
        ?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"] [tabindex="0"]`)
        ?.focus({ preventScroll: true })
    )
  }
  if (move) {
    move.current = (direction) => {
      const from = boxes.find((box) => box.id === selected)
      if (!from) {
        const first = boxes.find((box) => box.id === focusId) ?? boxes[0]
        if (first) goTo(first.id)
        return
      }
      if (direction === 'up' || direction === 'down') {
        const next = neighbour(boxes, from, direction)
        if (next) goTo(next.id)
        return
      }
      const parent = parents.get(from.id)
      const beside = neighbour(
        boxes.filter((box) => parent && parents.get(box.id) === parent),
        from,
        direction
      )
      if (beside) goTo(beside.id)
      else if (direction === 'left') {
        if (parent) goTo(parent)
      } else if (closed.includes(from.id)) {
        onCollapsed(closed.filter((id) => id !== from.id))
      } else {
        const inner = boxes.find((box) => parents.get(box.id) === from.id)
        if (inner) goTo(inner.id)
      }
    }
  }

  // Reframe the canvas smoothly when toggling between Tree and Radial modes.
  useEffect(() => {
    if (prevLayoutMode.current === layoutMode) return
    prevLayoutMode.current = layoutMode
    const frame = requestAnimationFrame(() => {
      void flow?.fitView({ duration: MOTION, padding: 0.12 })
    })
    return () => cancelAnimationFrame(frame)
  }, [layoutMode, flow])
  useLayoutEffect(() => {
    const focus = rows.find((r) => r.rowId === focusId)
    if (!focus) return
    const ancestors = new Set(
      rows.filter((r) => pathKey(focus.path).startsWith(pathKey(r.path) + '/')).map((r) => r.rowId)
    )
    const next = closed.filter((id) => !ancestors.has(id))
    if (next.length !== closed.length) onCollapsed(next)
  }, [focusId])
  useLayoutEffect(() => {
    if (!focusId) {
      lastFocus.current = undefined
      return
    }
    const node = nodes.find((n) => n.id === focusId)
    if (flow && node && lastFocus.current !== focusId) {
      lastFocus.current = focusId
      void flow.setCenter(
        node.position.x + (node.initialWidth ?? 240) / 2,
        node.position.y + (node.initialHeight ?? 76) / 2,
        {
          zoom: flow.getZoom(),
          duration: 0,
        }
      )
    }
  }, [flow, focusId, nodes])
  useLayoutEffect(() => {
    if (initialView || !canvas.current) return
    const initialize = () => {
      const width = canvas.current!.clientWidth
      const height = canvas.current!.clientHeight
      if (!width || !height) return
      let minX = 0
      let minY = 0
      let maxX = 240
      let maxY = 76
      for (const node of nodes) {
        minX = Math.min(minX, node.position.x)
        minY = Math.min(minY, node.position.y)
        maxX = Math.max(maxX, node.position.x + (node.initialWidth ?? 240))
        maxY = Math.max(maxY, node.position.y + (node.initialHeight ?? 76))
      }
      const zoom = Math.max(
        0.05,
        Math.min(1, width / (maxX - minX + 80), height / (maxY - minY + 80))
      )
      const next = {
        x: (width - (maxX - minX) * zoom) / 2 - minX * zoom,
        y: (height - (maxY - minY) * zoom) / 2 - minY * zoom,
        zoom,
      }
      setInitialView(next)
      save(next)
    }
    const observer = new ResizeObserver(initialize)
    observer.observe(canvas.current)
    initialize()
    return () => observer.disconnect()
  }, [initialView, nodes, save])
  return (
    <div className={'tree-canvas' + (layoutMode === 'radial' ? ' is-radial' : '')} ref={canvas}>
      <div className="tree-actions">
        <span className="tree-layout-switch" role="group" aria-label={tr('版面')}>
          <button
            className={layoutMode === 'tree' ? 'is-active' : undefined}
            aria-pressed={layoutMode === 'tree'}
            onClick={() => setLayoutMode('tree')}
          >
            {tr('樹狀')}
          </button>
          <button
            className={layoutMode === 'radial' ? 'is-active' : undefined}
            aria-pressed={layoutMode === 'radial'}
            onClick={() => setLayoutMode('radial')}
          >
            {tr('星圖')}
          </button>
        </span>
        <button
          onClick={() => {
            setConfirmExpandAll(false)
            onCollapsed([...structure.children.keys()])
          }}
        >
          {tr('全部收合')}
        </button>
        <button
          disabled={closed.length === 0}
          onClick={() => {
            if (rows.length > EXPAND_ALL_CONFIRM_THRESHOLD) {
              setConfirmExpandAll(true)
            } else {
              onCollapsed([])
            }
          }}
        >
          {tr('全部展開')}
        </button>
        <button
          onClick={() => {
            setConfirmExpandAll(false)
            onCollapsed(defaults)
          }}
        >
          {tr('重設展開')}
        </button>
        <span>
          {tr('顯示')}
          {visible.length} / {rows.length} {tr('個資料夾')}
        </span>
        {confirmExpandAll && (
          <span className="tree-expand-confirm" role="alert">
            <span>{tr('共 {0} 個資料夾，全部展開可能較慢，要繼續嗎？', rows.length)}</span>
            <button
              className="is-primary"
              onClick={() => {
                setConfirmExpandAll(false)
                onCollapsed([])
              }}
            >
              {tr('確定展開')}
            </button>
            <button onClick={() => setConfirmExpandAll(false)}>{tr('取消')}</button>
          </span>
        )}
      </div>
      {initialView && (
        <ReactFlow
          onInit={setFlow}
          nodes={shownNodes}
          edges={edges}
          nodeTypes={nodeTypes}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable
          elevateEdgesOnSelect={false}
          deleteKeyCode={null}
          fitView={false}
          defaultViewport={initialView}
          minZoom={0.05}
          maxZoom={4}
          onlyRenderVisibleElements
          zoomOnDoubleClick={false}
          onNodeClick={(_, node) => {
            if (!node.id.startsWith(LEAF_GROUP_PREFIX)) onSelect(node.id)
          }}
          onNodeDoubleClick={(_, node) => {
            if (!node.id.startsWith(LEAF_GROUP_PREFIX)) onOpen(node.id)
          }}
          onNodeContextMenu={(e, node) => {
            if (node.id.startsWith(LEAF_GROUP_PREFIX)) return
            e.preventDefault()
            onMenu(node.id, e.clientX, e.clientY)
          }}
          onMoveEnd={(_, v) => save(v)}
          // R-752: no "React Flow" label in the corner.
          proOptions={{ hideAttribution: true }}
        >
          <Background />
          <Controls showZoom={false} showFitView={false} showInteractive={false}>
            <ControlButton
              aria-label={tr('放大')}
              title={tr('放大')}
              onClick={() => void flow?.zoomIn()}
            >
              <Icon name="plus" />
            </ControlButton>
            <ControlButton
              aria-label={tr('縮小')}
              title={tr('縮小')}
              onClick={() => void flow?.zoomOut()}
            >
              <Icon name="minus" />
            </ControlButton>
            <ControlButton
              aria-label={tr('重設縮放')}
              title={tr('重設縮放')}
              onClick={() => void flow?.fitView()}
            >
              <Icon name="zoom-reset" />
            </ControlButton>
          </Controls>
          {nodes.length > 12 && <MiniMap pannable zoomable />}
        </ReactFlow>
      )}
    </div>
  )
}
