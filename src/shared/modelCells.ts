import { type FolderRow } from './modelTypes'

export function fieldValue(row: FolderRow, attributeId: string): unknown {
  const override = row.record?.projectOverrides[row.projectId]?.find(
    (a) => a.attributeId === attributeId
  )
  return (override ?? row.record?.attributes.find((a) => a.attributeId === attributeId))?.value
}
