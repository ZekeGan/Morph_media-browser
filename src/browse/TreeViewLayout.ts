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
// - Unexpanded leaf siblings under any parent pack tightly into staggered concentric inner rings.
// - Expanded sub-branches each form their own circular sub-cluster and orbit outside the inner core,
//   sized via exact chord-angle packing (zero card overlap, dramatically smaller radius than single-ring radial).
export function computeRadialLayout(
  visible: FolderRow[],
  sizes: Map<string, BoxSize>
): TreeLayoutResult {
  const { children, roots } = buildVisibleHierarchy(visible)
  const positions = new Map<string, { x: number; y: number }>()
  const packedIds = new Set<string>()
  const edges: Edge[] = []

  if (!visible.length) return { positions, packedIds, groups: [], edges }

  const PAD = 26
  const selfRadius = (id: string) => {
    const s = sizes.get(id)!
    return Math.hypot(s.width, s.height) / 2
  }

  type Cluster = {
    row: FolderRow
    radius: number
    nodes: { id: string; dx: number; dy: number }[]
  }

  // Exact minimum orbit radius so circles of radii `radii` with gap `gap` fit around (0,0) outside `minR`.
  const solveOrbitRadius = (radii: number[], minR: number, gap: number): number => {
    if (radii.length === 0) return minR
    let lo = Math.max(minR, ...radii.map((r) => minR + r + gap))
    if (radii.length === 1) return lo
    const angleSum = (R: number) =>
      radii.reduce((sum, r) => sum + 2 * Math.asin(Math.min(1, (r + gap / 2) / R)), 0)
    if (angleSum(lo) <= 2 * Math.PI) return lo
    let hi = lo * 2
    while (angleSum(hi) > 2 * Math.PI) hi *= 2
    for (let iter = 0; iter < 24; iter++) {
      const mid = (lo + hi) / 2
      if (angleSum(mid) > 2 * Math.PI) lo = mid
      else hi = mid
    }
    return hi
  }

  const layoutCluster = (row: FolderRow): Cluster => {
    const coreR = selfRadius(row.rowId)
    const kids = children.get(row.rowId) ?? []
    const nodes: { id: string; dx: number; dy: number }[] = [{ id: row.rowId, dx: 0, dy: 0 }]
    if (!kids.length) return { row, radius: coreR, nodes }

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

    let occupiedR = coreR

    // 1. Pack direct leaves into tight staggered concentric rings around this parent.
    if (leaves.length > 0) {
      const maxLeafR = Math.max(...leaves.map((l) => selfRadius(l.rowId)))
      const ringStep = maxLeafR * 2 + PAD
      let ringR = occupiedR + PAD + maxLeafR
      let cursor = 0
      let ringIndex = 0
      while (cursor < leaves.length) {
        const halfChord = Math.min(1, (maxLeafR + PAD / 2) / ringR)
        const capacity = Math.max(1, Math.floor(Math.PI / Math.asin(halfChord)))
        const slice = leaves.slice(cursor, cursor + capacity)
        const offset = (ringIndex % 2) * (Math.PI / slice.length)
        slice.forEach((leaf, idx) => {
          const angle = -Math.PI / 2 + offset + (idx / slice.length) * 2 * Math.PI
          nodes.push({
            id: leaf.rowId,
            dx: Math.cos(angle) * ringR,
            dy: Math.sin(angle) * ringR,
          })
        })
        occupiedR = ringR + maxLeafR
        cursor += slice.length
        ringR += ringStep
        ringIndex++
      }
    }

    // 2. Orbit expanded sub-clusters outside the inner leaf core with proportional angular wedges.
    if (branches.length > 0) {
      const radii = branches.map((b) => b.radius)
      const orbitR = solveOrbitRadius(radii, occupiedR + PAD, PAD)
      const spans = radii.map((r) => 2 * Math.asin(Math.min(1, (r + PAD / 2) / orbitR)))
      const totalSpan = spans.reduce((a, b) => a + b, 0)
      const scale = totalSpan > 0 ? (2 * Math.PI) / totalSpan : 1
      let cursorAngle = -Math.PI / 2
      let outerR = occupiedR
      branches.forEach((branch, idx) => {
        const wedge = spans[idx] * scale
        const angle = cursorAngle + wedge / 2
        cursorAngle += wedge
        const bx = Math.cos(angle) * orbitR
        const by = Math.sin(angle) * orbitR
        for (const n of branch.nodes) {
          nodes.push({ id: n.id, dx: bx + n.dx, dy: by + n.dy })
        }
        outerR = Math.max(outerR, orbitR + branch.radius)
      })
      occupiedR = outerR
    }

    return { row, radius: occupiedR, nodes }
  }

  const rootClusters = roots.map(layoutCluster)
  if (rootClusters.length === 1) {
    for (const n of rootClusters[0].nodes) {
      const s = sizes.get(n.id)!
      positions.set(n.id, { x: n.dx - s.width / 2, y: n.dy - s.height / 2 })
    }
  } else {
    const radii = rootClusters.map((c) => c.radius)
    const orbitR = solveOrbitRadius(radii, PAD, PAD * 2)
    const spans = radii.map((r) => 2 * Math.asin(Math.min(1, (r + PAD) / orbitR)))
    const totalSpan = spans.reduce((a, b) => a + b, 0)
    const scale = totalSpan > 0 ? (2 * Math.PI) / totalSpan : 1
    let cursorAngle = -Math.PI / 2
    rootClusters.forEach((cluster, idx) => {
      const wedge = spans[idx] * scale
      const angle = cursorAngle + wedge / 2
      cursorAngle += wedge
      const rx = Math.cos(angle) * orbitR
      const ry = Math.sin(angle) * orbitR
      for (const n of cluster.nodes) {
        const s = sizes.get(n.id)!
        positions.set(n.id, { x: rx + n.dx - s.width / 2, y: ry + n.dy - s.height / 2 })
      }
    })
  }

  return { positions, packedIds, groups: [], edges }
}
