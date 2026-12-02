// Pure layout algorithms for TreeView (R-607):
// 1. Left-aligned recursive tree layout with inline multi-column grid packing for consecutive unexpanded siblings
//    (zero edge/box overlap, preserves exact sibling order even when one sibling is expanded).
// 2. Radial star-map layout (concentric rings with automatic multi-ring leaf staggering so large flat libraries
//    render as a balanced circular galaxy instead of a giant hollow ring).
import type { Edge } from '@xyflow/react'

import { parentPath, pathKey } from '../../shared/browse'
import type { FolderRow } from '../../shared/model'

export type TreeLayoutMode = 'tree' | 'radial'

export const LEAF_GROUP_PREFIX = '__leaf_group:'
const LEAF_GRID_THRESHOLD = 6
const LEAF_GRID_MAX_COLS = 8
const LEAF_GAP = 16
const LEAF_PAD = 14
const RANK_GAP = 80
const SIBLING_GAP = 22

export type BoxSize = { width: number; height: number }

export interface LeafGroupBox {
  id: string
  parentId: string
  count: number
  x: number
  y: number
  width: number
  height: number
}

export interface TreeLayoutResult {
  positions: Map<string, { x: number; y: number }>
  packedIds: Set<string>
  groups: LeafGroupBox[]
  edges: Edge[]
}

function buildVisibleHierarchy(visible: FolderRow[]) {
  const byPath = new Map(visible.map((r) => [pathKey(r.path), r.rowId]))
  const children = new Map<string, FolderRow[]>()
  const roots: FolderRow[] = []
  for (const row of visible) {
    const above = byPath.get(pathKey(parentPath(row.path)))
    if (above) {
      const list = children.get(above) ?? []
      list.push(row)
      children.set(above, list)
    } else {
      roots.push(row)
    }
  }
  return { children, roots }
}

// Left-aligned recursive tree layout: every subtree claims an exclusive vertical band [topY, topY + height],
// and wide leaf-grid blocks grow strictly rightward from childX — mathematically eliminating edge/box overlap.
export function computeLeftTreeLayout(
  visible: FolderRow[],
  sizes: Map<string, BoxSize>,
  cellW: number
): TreeLayoutResult {
  const { children, roots } = buildVisibleHierarchy(visible)
  const positions = new Map<string, { x: number; y: number }>()
  const packedIds = new Set<string>()
  const groups: LeafGroupBox[] = []
  const edges: Edge[] = []

  type Run =
    | { kind: 'single'; row: FolderRow }
    | {
        kind: 'grid'
        id: string
        parentId: string
        leaves: FolderRow[]
        cols: number
        rowTops: number[]
        width: number
        height: number
      }

  const runsByParent = new Map<string, Run[]>()
  const subtreeHeight = new Map<string, number>()

  const buildGridRun = (
    parentId: string,
    leaves: FolderRow[],
    seq: number,
    sharedCols: number
  ): Run => {
    const cols = Math.min(sharedCols, leaves.length)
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
    return {
      kind: 'grid',
      id: `${LEAF_GROUP_PREFIX}${parentId}:${seq}`,
      parentId,
      leaves,
      cols,
      rowTops,
      width: LEAF_PAD * 2 + cols * cellW + (cols - 1) * LEAF_GAP,
      height: cursorY - LEAF_GAP + LEAF_PAD,
    }
  }

  const measure = (row: FolderRow): number => {
    const kids = children.get(row.rowId) ?? []
    const selfH = sizes.get(row.rowId)!.height
    if (!kids.length) {
      subtreeHeight.set(row.rowId, selfH)
      return selfH
    }
    // Check total unexpanded children under this parent so an expanded sibling never causes
    // a short adjacent run (< 6) of unexpanded leaves to detach into loose single-column nodes.
    const totalUnexpanded = kids.filter(
      (kid) => (children.get(kid.rowId)?.length ?? 0) === 0
    ).length
    const useGrid = totalUnexpanded >= LEAF_GRID_THRESHOLD
    const sharedCols = Math.min(
      LEAF_GRID_MAX_COLS,
      Math.max(2, Math.ceil(Math.sqrt(totalUnexpanded)))
    )
    const runs: Run[] = []
    let buffer: FolderRow[] = []
    let seq = 0
    const flush = () => {
      if (!buffer.length) return
      if (useGrid) {
        runs.push(buildGridRun(row.rowId, buffer, seq++, sharedCols))
      } else {
        for (const item of buffer) runs.push({ kind: 'single', row: item })
      }
      buffer = []
    }
    for (const kid of kids) {
      const kidHasVisibleKids = (children.get(kid.rowId)?.length ?? 0) > 0
      if (kidHasVisibleKids) {
        flush()
        runs.push({ kind: 'single', row: kid })
      } else {
        buffer.push(kid)
      }
    }
    flush()
    runsByParent.set(row.rowId, runs)

    let totalKidsH = 0
    runs.forEach((run, idx) => {
      if (idx > 0) totalKidsH += SIBLING_GAP
      totalKidsH += run.kind === 'grid' ? run.height : measure(run.row)
    })
    const h = Math.max(selfH, totalKidsH)
    subtreeHeight.set(row.rowId, h)
    return h
  }

  const place = (row: FolderRow, x: number, topY: number) => {
    const selfSize = sizes.get(row.rowId)!
    const bandH = subtreeHeight.get(row.rowId) ?? selfSize.height
    const selfY = topY + (bandH - selfSize.height) / 2
    positions.set(row.rowId, { x, y: selfY })

    const runs = runsByParent.get(row.rowId)
    if (!runs?.length) return

    let totalRunsH = 0
    runs.forEach((run, idx) => {
      if (idx > 0) totalRunsH += SIBLING_GAP
      totalRunsH +=
        run.kind === 'grid'
          ? run.height
          : (subtreeHeight.get(run.row.rowId) ?? sizes.get(run.row.rowId)!.height)
    })
    const childX = x + selfSize.width + RANK_GAP
    let cursorY = topY + (bandH - totalRunsH) / 2

    for (const run of runs) {
      if (run.kind === 'grid') {
        groups.push({
          id: run.id,
          parentId: run.parentId,
          count: run.leaves.length,
          x: childX,
          y: cursorY,
          width: run.width,
          height: run.height,
        })
        edges.push({
          id: `${row.rowId}/${run.id}`,
          source: row.rowId,
          target: run.id,
          type: 'smoothstep',
        })
        run.leaves.forEach((leaf, index) => {
          const col = index % run.cols
          const r = Math.floor(index / run.cols)
          packedIds.add(leaf.rowId)
          positions.set(leaf.rowId, {
            x: childX + LEAF_PAD + col * (cellW + LEAF_GAP),
            y: cursorY + run.rowTops[r],
          })
        })
        cursorY += run.height + SIBLING_GAP
      } else {
        const kidBandH = subtreeHeight.get(run.row.rowId) ?? sizes.get(run.row.rowId)!.height
        edges.push({
          id: `${row.rowId}/${run.row.rowId}`,
          source: row.rowId,
          target: run.row.rowId,
          type: 'smoothstep',
        })
        place(run.row, childX, cursorY)
        cursorY += kidBandH + SIBLING_GAP
      }
    }
  }

  let rootY = 0
  for (const root of roots) {
    const h = measure(root)
    place(root, 0, rootY)
    rootY += h + SIBLING_GAP * 2
  }
  return { positions, packedIds, groups, edges }
}

// Radial star-map layout: places root at center and radiates descendants along concentric circles.
// When a single parent has many leaf children (e.g. 360 music albums), distributes them across staggered
// concentric rings so the full library forms a compact circular galaxy with zero overlapping nodes.
export function computeRadialLayout(
  visible: FolderRow[],
  sizes: Map<string, BoxSize>
): TreeLayoutResult {
  const { children, roots } = buildVisibleHierarchy(visible)
  const positions = new Map<string, { x: number; y: number }>()
  const packedIds = new Set<string>()
  const edges: Edge[] = []

  if (!visible.length) return { positions, packedIds, groups: [], edges }

  // Estimate maximum node footprint for spacing.
  let maxW = 240
  let maxH = 76
  for (const s of sizes.values()) {
    if (s.width > maxW) maxW = s.width
    if (s.height > maxH) maxH = s.height
  }
  const ringStep = Math.max(maxW, maxH) + 70
  const nodeArc = Math.hypot(maxW, maxH) * 0.88 + 24

  // Special case: single root with many direct leaf children and no deeper branches (e.g. 360 music / 240 games).
  const isFlatStar =
    roots.length === 1 &&
    (children.get(roots[0].rowId)?.length ?? 0) > 12 &&
    (children.get(roots[0].rowId) ?? []).every((c) => (children.get(c.rowId)?.length ?? 0) === 0)

  if (isFlatStar) {
    const root = roots[0]
    const rootSize = sizes.get(root.rowId)!
    positions.set(root.rowId, { x: -rootSize.width / 2, y: -rootSize.height / 2 })
    const kids = children.get(root.rowId) ?? []
    let cursor = 0
    let ring = 1
    while (cursor < kids.length) {
      const radius = ring * ringStep + 140
      const capacity = Math.max(6, Math.floor((2 * Math.PI * radius) / nodeArc))
      const slice = kids.slice(cursor, cursor + capacity)
      const angleOffset = (ring % 2) * (Math.PI / slice.length)
      slice.forEach((kid, idx) => {
        const angle = -Math.PI / 2 + angleOffset + (idx / slice.length) * 2 * Math.PI
        const s = sizes.get(kid.rowId)!
        positions.set(kid.rowId, {
          x: Math.cos(angle) * radius - s.width / 2,
          y: Math.sin(angle) * radius - s.height / 2,
        })
        edges.push({
          id: `${root.rowId}/${kid.rowId}`,
          source: root.rowId,
          target: kid.rowId,
          type: 'straight',
        })
      })
      cursor += slice.length
      ring++
    }
    return { positions, packedIds, groups: [], edges }
  }

  // General multi-level radial tree: angular wedge proportional to leaf weight, depth radii scaled to avoid overlap.
  const weight = new Map<string, number>()
  const depthOf = new Map<string, number>()
  const countAtDepth = new Map<number, number>()

  const measureWeight = (row: FolderRow, depth: number): number => {
    depthOf.set(row.rowId, depth)
    countAtDepth.set(depth, (countAtDepth.get(depth) ?? 0) + 1)
    const kids = children.get(row.rowId) ?? []
    if (!kids.length) {
      weight.set(row.rowId, 1)
      return 1
    }
    let sum = 0
    for (const kid of kids) sum += measureWeight(kid, depth + 1)
    weight.set(row.rowId, sum)
    return sum
  }

  let totalWeight = 0
  for (const root of roots) totalWeight += measureWeight(root, 0)

  const maxDepth = Math.max(0, ...countAtDepth.keys())
  const radiusAtDepth = new Map<number, number>()
  radiusAtDepth.set(0, roots.length > 1 ? ringStep : 0)
  for (let d = 1; d <= maxDepth; d++) {
    const prev = radiusAtDepth.get(d - 1) ?? 0
    const count = countAtDepth.get(d) ?? 1
    const needed = (count * nodeArc) / (2 * Math.PI)
    radiusAtDepth.set(d, Math.max(prev + ringStep, needed))
  }

  const placeRadial = (row: FolderRow, startAngle: number, endAngle: number) => {
    const d = depthOf.get(row.rowId) ?? 0
    const r = radiusAtDepth.get(d) ?? 0
    const mid = (startAngle + endAngle) / 2
    const s = sizes.get(row.rowId)!
    positions.set(row.rowId, {
      x: Math.cos(mid) * r - s.width / 2,
      y: Math.sin(mid) * r - s.height / 2,
    })

    const kids = children.get(row.rowId) ?? []
    if (!kids.length) return
    const parentW = weight.get(row.rowId) ?? 1
    let angle = startAngle
    for (const kid of kids) {
      const span = ((weight.get(kid.rowId) ?? 1) / parentW) * (endAngle - startAngle)
      edges.push({
        id: `${row.rowId}/${kid.rowId}`,
        source: row.rowId,
        target: kid.rowId,
        type: 'straight',
      })
      placeRadial(kid, angle, angle + span)
      angle += span
    }
  }

  let cursorAngle = -Math.PI / 2
  for (const root of roots) {
    const span = ((weight.get(root.rowId) ?? 1) / Math.max(1, totalWeight)) * 2 * Math.PI
    placeRadial(root, cursorAngle, cursorAngle + span)
    cursorAngle += span
  }

  return { positions, packedIds, groups: [], edges }
}
