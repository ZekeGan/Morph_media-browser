import dagre from '@dagrejs/dagre'
import {
  Background,
  ControlButton,
  Controls,
  type Edge,
  Handle,
  MiniMap,
  type Node,
  Position,
  ReactFlow,
  type ReactFlowInstance,
} from '@xyflow/react'
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from 'react'

import {
  defaultTreeCollapsed,
  parentPath,
  pathKey,
  treeStructure,
  visibleTreeRows,
} from '../../shared/browse'
import type { FolderRow, Project } from '../../shared/model'

import { Icon } from '../common/icons'
import { BoundaryFlag } from '../game/BoundaryFlag'
import { t as tr, useLocale } from '../i18n'
import { KindIcon } from './folderKind'
import { TREE_CARD_WIDTH, treeCardHeight, TreeCardNode } from './TreeCardNode'

import '@xyflow/react/dist/style.css'

const LEAF_GROUP_PREFIX = '__leaf_group:'
const LEAF_GRID_THRESHOLD = 6
const LEAF_GRID_MAX_COLS = 8
const LEAF_GAP = 16
const LEAF_PAD = 14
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
  const [confirmExpandAll, setConfirmExpandAll] = useState(false)
  const lastFocus = useRef<string | undefined>(undefined)
  const { nodes, edges } = useMemo(() => {
    const graph = new dagre.graphlib.Graph()
      .setGraph({ rankdir: 'LR', ranksep: 80, nodesep: 22 })
      .setDefaultEdgeLabel(() => ({}))
    const byPath = new Map(visible.map((r) => [pathKey(r.path), r.rowId]))
    const edges: Edge[] = []
    // Each node's size: the fixed label, or the card's width and the height of its card layout.
    const sizes = new Map(
      visible.map((row) => [
        row.rowId,
        cards
          ? {
              width: TREE_CARD_WIDTH,
              height: treeCardHeight(cards.project, row, cards.isWork(row.rowId)),
            }
          : { width: 240, height: 76 },
      ])
    )
    // R-607: group direct leaf children of the same visible parent into a compact multi-column grid when >= threshold.
    const leavesByParent = new Map<string, FolderRow[]>()
    for (const row of visible) {
      if ((structure.children.get(row.rowId)?.length ?? 0) > 0) continue
      const above = byPath.get(pathKey(parentPath(row.path)))
      if (!above) continue
      const list = leavesByParent.get(above) ?? []
      list.push(row)
      leavesByParent.set(above, list)
    }

    type LeafGroupPlan = {
      groupId: string
      parentId: string
      leaves: FolderRow[]
      cols: number
      cellW: number
      rowTops: number[]
      width: number
      height: number
    }

    const leafGroups: LeafGroupPlan[] = []
    const packedLeafSlot = new Map<string, { group: LeafGroupPlan; col: number; row: number }>()
    for (const [parentId, leaves] of leavesByParent) {
      if (leaves.length < LEAF_GRID_THRESHOLD) continue
      const cols = Math.min(LEAF_GRID_MAX_COLS, Math.max(2, Math.ceil(Math.sqrt(leaves.length))))
      const cellW = cards ? TREE_CARD_WIDTH : 240
      const rowCount = Math.ceil(leaves.length / cols)
      const rowHeights = Array.from({ length: rowCount }, () => 0)
      leaves.forEach((leaf, index) => {
        const r = Math.floor(index / cols)
        rowHeights[r] = Math.max(rowHeights[r], sizes.get(leaf.rowId)!.height)
      })
      const rowTops: number[] = []
      let cursorY = LEAF_PAD
      for (const h of rowHeights) {
        rowTops.push(cursorY)
        cursorY += h + LEAF_GAP
      }
      const width = LEAF_PAD * 2 + cols * cellW + (cols - 1) * LEAF_GAP
      const height = cursorY - LEAF_GAP + LEAF_PAD
      const group: LeafGroupPlan = {
        groupId: LEAF_GROUP_PREFIX + parentId,
        parentId,
        leaves,
        cols,
        cellW,
        rowTops,
        width,
        height,
      }
      leafGroups.push(group)
      leaves.forEach((leaf, index) => {
        packedLeafSlot.set(leaf.rowId, {
          group,
          col: index % cols,
          row: Math.floor(index / cols),
        })
      })
    }

    for (const row of visible) {
      if (!packedLeafSlot.has(row.rowId)) graph.setNode(row.rowId, sizes.get(row.rowId)!)
    }
    for (const group of leafGroups) {
      graph.setNode(group.groupId, { width: group.width, height: group.height })
      graph.setEdge(group.parentId, group.groupId)
      edges.push({
        id: group.parentId + '/' + group.groupId,
        source: group.parentId,
        target: group.groupId,
        type: 'smoothstep',
      })
    }
    for (const row of visible) {
      if (packedLeafSlot.has(row.rowId)) continue
      const above = byPath.get(pathKey(parentPath(row.path)))
      if (above) {
        graph.setEdge(above, row.rowId)
        edges.push({
          id: above + '/' + row.rowId,
          source: above,
          target: row.rowId,
          type: 'smoothstep',
        })
      }
    }
    dagre.layout(graph)
    const groupNodes: Node[] = leafGroups.map((group) => {
      const pos = graph.node(group.groupId)
      return {
        id: group.groupId,
        type: 'leafGroup',
        initialWidth: group.width,
        initialHeight: group.height,
        position: { x: pos.x - group.width / 2, y: pos.y - group.height / 2 },
        targetPosition: 'left' as Node['targetPosition'],
        selectable: false,
        focusable: false,
        zIndex: -1,
        data: { count: group.leaves.length },
        style: { width: group.width, height: group.height, pointerEvents: 'none' },
      }
    })
    const groupOrigin = new Map(groupNodes.map((n) => [n.id, n.position]))
    const rowNodes: Node[] = visible.map((r) => {
      const size = sizes.get(r.rowId)!
      const slot = packedLeafSlot.get(r.rowId)
      const position = slot
        ? {
            x:
              groupOrigin.get(slot.group.groupId)!.x +
              LEAF_PAD +
              slot.col * (slot.group.cellW + LEAF_GAP),
            y: groupOrigin.get(slot.group.groupId)!.y + slot.group.rowTops[slot.row],
          }
        : (() => {
            const pos = graph.node(r.rowId)
            return { x: pos.x - size.width / 2, y: pos.y - size.height / 2 }
          })()
      const count = structure.children.get(r.rowId)?.length ?? 0
      const isClosed = closed.includes(r.rowId)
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
          <Icon name={isClosed ? 'plus' : 'minus'} size={15} />
        </button>
      )
      return {
        id: r.rowId,
        ...(slot ? { className: 'tree-leaf-item' } : {}),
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
                    <BoundaryFlag detail={tr('內部未納管')} />
                  ) : r.readonly ? (
                    tr('唯讀')
                  ) : (
                    tr('第 ') + r.depth + tr(' 層')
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
        node.type = 'card'
        node.data = {
          card: cards.card(visible[i], () => actions.current.onOpen(visible[i].rowId)),
          compact: node.data.label,
          toggle: node.data.toggle,
        }
      })
    }
    return { nodes: [...groupNodes, ...rowNodes], edges }
  }, [visible, structure, closed, locale, cards])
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
    <div className="tree-canvas" ref={canvas}>
      <div className="tree-actions">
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
          {tr('展開全部')}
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
          nodes={nodes.map((n) => ({ ...n, selected: n.id === selected }))}
          edges={edges}
          nodeTypes={nodeTypes}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable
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
              <Icon name="focus" />
            </ControlButton>
          </Controls>
          {nodes.length > 12 && <MiniMap pannable zoomable />}
        </ReactFlow>
      )}
    </div>
  )
}
