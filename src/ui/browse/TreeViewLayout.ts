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
    // Partition into expanded branches first and ALL unexpanded siblings together below, so expanded items
    // (e.g. albums with an expanded `scan/` folder) never fragment unexpanded siblings into 1-card mini-grids.
    const expanded: FolderRow[] = []
    const unexpanded: FolderRow[] = []
    for (const kid of kids) {
      if ((children.get(kid.rowId)?.length ?? 0) > 0) expanded.push(kid)
      else unexpanded.push(kid)
    }
    const runs: Run[] = expanded.map((kid) => ({ kind: 'single', row: kid }))
    if (unexpanded.length >= LEAF_GRID_THRESHOLD) {
      const sharedCols = Math.min(
        LEAF_GRID_MAX_COLS,
        Math.max(2, Math.ceil(Math.sqrt(unexpanded.length)))
      )
      runs.push(buildGridRun(row.rowId, unexpanded, 0, sharedCols))
    } else {
      for (const item of unexpanded) runs.push({ kind: 'single', row: item })
    }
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

// Galaxy-cluster radial layout (R-607):
// - Unexpanded leaf siblings under any parent pack into aspect-aware elliptical rings (guaranteed zero
//   rectangle overlap via normalized-space circle packing, 3x tighter vertically for wide label nodes).
// - Expanded sub-branches each form their own centroid-centered circular sub-cluster (cutting 1-2 child
//   branch radii nearly in half) and orbit outside the inner core with per-branch snug radii.
export function computeRadialLayout(
  visible: FolderRow[],
  sizes: Map<string, BoxSize>
): TreeLayoutResult {
  const { children, roots } = buildVisibleHierarchy(visible)
  const positions = new Map<string, { x: number; y: number }>()
  const packedIds = new Set<string>()
  const edges: Edge[] = []

  if (!visible.length) return { positions, packedIds, groups: [], edges }

  const PAD = 18

  type PlacedNode = { id: string; x: number; y: number }
  type Cluster = {
    row: FolderRow
    radius: number
    // Coordinates of every node's center relative to the cluster's geometric centroid (0, 0).
    nodes: PlacedNode[]
  }

  // Exact distance from (0,0) to the farthest corner of a rectangle centered at (x, y).
  const farthestCorner = (id: string, x: number, y: number) => {
    const s = sizes.get(id)!
    const dx = Math.abs(x) + s.width / 2
    const dy = Math.abs(y) + s.height / 2
    return Math.hypot(dx, dy)
  }

  // Re-center a cluster around its true bounding-box midpoint and compute its tight enclosing circle radius.
  const finalizeCluster = (row: FolderRow, raw: PlacedNode[]): Cluster => {
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const n of raw) {
      const s = sizes.get(n.id)!
      minX = Math.min(minX, n.x - s.width / 2)
      maxX = Math.max(maxX, n.x + s.width / 2)
      minY = Math.min(minY, n.y - s.height / 2)
      maxY = Math.max(maxY, n.y + s.height / 2)
    }
    const cx = (minX + maxX) / 2
    const cy = (minY + maxY) / 2
    const nodes = raw.map((n) => ({ id: n.id, x: n.x - cx, y: n.y - cy }))
    let radius = 0
    for (const n of nodes) {
      radius = Math.max(radius, farthestCorner(n.id, n.x, n.y))
    }
    return { row, radius, nodes }
  }

  // Solve minimum common scale so sibling sub-clusters orbiting at their own snug radius `r_i = max(baseR, minR + rad_i + gap)`
  // never collide with neighbors around (0, 0).
  const solveOrbitExtra = (radii: number[], minR: number, gap: number): number => {
    if (radii.length <= 1) return 0
    const angleSum = (extra: number) =>
      radii.reduce((sum, r) => {
        const orbit = minR + r + gap + extra
        return sum + 2 * Math.asin(Math.min(1, (r + gap / 2) / orbit))
      }, 0)
    if (angleSum(0) <= 2 * Math.PI) return 0
    let lo = 0
    let hi = Math.max(200, minR + Math.max(...radii))
    while (angleSum(hi) > 2 * Math.PI) hi *= 2
    for (let iter = 0; iter < 24; iter++) {
      const mid = (lo + hi) / 2
      if (angleSum(mid) > 2 * Math.PI) lo = mid
      else hi = mid
    }
    return hi
  }

  const layoutCluster = (row: FolderRow): Cluster => {
    const coreSize = sizes.get(row.rowId)!
    const kids = children.get(row.rowId) ?? []
    const raw: PlacedNode[] = [{ id: row.rowId, x: 0, y: 0 }]
    if (!kids.length) return finalizeCluster(row, raw)

    const leaves: FolderRow[] = []
    const branches: Cluster[] = []
    for (const kid of kids) {
      if ((children.get(kid.rowId)?.length ?? 0) > 0) {
        branches.push(layoutCluster(kid))
      } else {
        leaves.push(kid)
      }
      edges.push({
        id: `${row.rowId}/${kid.rowId}`,
        source: row.rowId,
        target: kid.rowId,
        type: 'straight',
      })
    }

    // 1. Pack direct leaves in normalized aspect-aware elliptical rings:
    //    In normalized coords (x/sx, y/sy), a separation of >= 2*sqrt(2) guarantees |dx| >= w+PAD OR |dy| >= h+PAD.
    let innerRadius = farthestCorner(row.rowId, 0, 0)
    if (leaves.length > 0) {
      let maxW = coreSize.width
      let maxH = coreSize.height
      for (const l of leaves) {
        const s = sizes.get(l.rowId)!
        if (s.width > maxW) maxW = s.width
        if (s.height > maxH) maxH = s.height
      }
      const sx = (maxW + PAD) / 2
      const sy = (maxH + PAD) / 2
      const unitStep = 2 * Math.SQRT2
      let normR = unitStep
      let cursor = 0
      let ringIndex = 0
      while (cursor < leaves.length) {
        const halfChord = Math.min(1, Math.SQRT2 / normR)
        const capacity = Math.max(1, Math.floor(Math.PI / Math.asin(halfChord)))
        const slice = leaves.slice(cursor, cursor + capacity)
        const offset = (ringIndex % 2) * (Math.PI / slice.length)
        slice.forEach((leaf, idx) => {
          const angle = -Math.PI / 2 + offset + (idx / slice.length) * 2 * Math.PI
          const lx = Math.cos(angle) * normR * sx
          const ly = Math.sin(angle) * normR * sy
          raw.push({ id: leaf.rowId, x: lx, y: ly })
          innerRadius = Math.max(innerRadius, farthestCorner(leaf.rowId, lx, ly))
        })
        cursor += slice.length
        normR += unitStep
        ringIndex++
      }
    }

    // 2. Place expanded sub-clusters outside the inner core, each hugging its own snug orbit radius.
    if (branches.length > 0) {
      const radii = branches.map((b) => b.radius)
      const extra = solveOrbitExtra(radii, innerRadius, PAD)
      const spans = radii.map((r) => {
        const orbit = innerRadius + r + PAD + extra
        return 2 * Math.asin(Math.min(1, (r + PAD / 2) / orbit))
      })
      const totalSpan = spans.reduce((a, b) => a + b, 0)
      const scale = totalSpan > 0 ? (2 * Math.PI) / totalSpan : 1
      let cursorAngle = -Math.PI / 2
      branches.forEach((branch, idx) => {
        const wedge = spans[idx] * scale
        const angle = cursorAngle + wedge / 2
        cursorAngle += wedge
        const orbit = innerRadius + branch.radius + PAD + extra
        const bx = Math.cos(angle) * orbit
        const by = Math.sin(angle) * orbit
        for (const n of branch.nodes) {
          raw.push({ id: n.id, x: bx + n.x, y: by + n.y })
        }
      })
    }

    return finalizeCluster(row, raw)
  }

  const rootClusters = roots.map(layoutCluster)
  if (rootClusters.length === 1) {
    for (const n of rootClusters[0].nodes) {
      const s = sizes.get(n.id)!
      positions.set(n.id, { x: n.x - s.width / 2, y: n.y - s.height / 2 })
    }
  } else {
    const radii = rootClusters.map((c) => c.radius)
    const extra = solveOrbitExtra(radii, 0, PAD * 2)
    const spans = radii.map((r) => {
      const orbit = r + PAD * 2 + extra
      return 2 * Math.asin(Math.min(1, (r + PAD) / orbit))
    })
    const totalSpan = spans.reduce((a, b) => a + b, 0)
    const scale = totalSpan > 0 ? (2 * Math.PI) / totalSpan : 1
    let cursorAngle = -Math.PI / 2
    rootClusters.forEach((cluster, idx) => {
      const wedge = spans[idx] * scale
      const angle = cursorAngle + wedge / 2
      cursorAngle += wedge
      const orbit = cluster.radius + PAD * 2 + extra
      const rx = Math.cos(angle) * orbit
      const ry = Math.sin(angle) * orbit
      for (const n of cluster.nodes) {
        const s = sizes.get(n.id)!
        positions.set(n.id, { x: rx + n.x - s.width / 2, y: ry + n.y - s.height / 2 })
      }
    })
  }

  return { positions, packedIds, groups: [], edges }
}
