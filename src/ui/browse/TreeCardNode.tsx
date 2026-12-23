import { Handle, type NodeProps, Position } from '@xyflow/react'
import { memo, type ReactNode } from 'react'

import { CARD_GAP, CARD_ROW, placeCells } from '../../shared/cardGrid'
import { cellVisible } from '../../shared/cells'
import { rowCells } from '../../shared/layouts'
import type { FolderRow, Project } from '../../shared/model'

import './tree-card.css'

// R-466: TREE nodes drawn as the folder's card. A node is as tall as the card layout the folder uses.
export const TREE_CARD_WIDTH = 280
// The card's padding and border (style.css `.folder-card`), above and below the grid.
const CARD_CHROME = 30

export function treeCardHeight(project: Project, row: FolderRow, work: boolean) {
  const placed = placeCells(rowCells(project, row, work), (cell) => cellVisible(cell, row, project))
  const rows = placed.reduce((most, { y, h }) => Math.max(most, y + h), 1)
  return rows * (CARD_ROW + CARD_GAP) - CARD_GAP + CARD_CHROME
}

export type TreeCardData = {
  card: ReactNode
  toggle: ReactNode
}

export const TreeCardNode = memo(function TreeCardNode({ data }: NodeProps) {
  const { card, toggle } = data as TreeCardData
  return (
    <div className="tree-card-node folder-card">
      <Handle type="target" position={Position.Left} isConnectable={false} />
      {card}
      {toggle && <div className="tree-card-toggle">{toggle}</div>}
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  )
})
