// Pure problem/pending counters kept separate from ProblemsDialog so App.tsx can lazy-load the dialog (R-665).
import { pathKey } from '../../shared/browse'
import type { FolderRow, LinkedProject, Snapshot } from '../../shared/model'
import { isNewerFormat } from '../../shared/upgrade'

type Overview = Pick<Snapshot, 'projects' | 'rows' | 'problems'>

// One folder of the list. Several projects can hold the same folder; it is one thing to settle, so it is listed once with
// all of them (R-832). `row`: that of the first project; every action works on the folder itself.
export interface FolderProblem {
  row: FolderRow
  projectIds: string[]
}

const byFolder = (rows: FolderRow[]) => {
  const found = new Map<string, FolderProblem>()
  for (const row of rows) {
    const known = found.get(pathKey(row.path))
    if (!known) found.set(pathKey(row.path), { row, projectIds: [row.projectId] })
    else if (!known.projectIds.includes(row.projectId)) known.projectIds.push(row.projectId)
  }
  return [...found.values()]
}

// Projects that a newer version wrote, or whose root folder it wrote; those of one folder together. Where another project
// lists that folder as well, they join its row instead.
const byRoot = (projects: LinkedProject[], listed: FolderProblem[]) => {
  const found = new Map<string, LinkedProject[]>()
  for (const project of projects) {
    const root = pathKey(project.root)
    const folder = listed.find((item) => pathKey(item.row.path) === root)
    if (folder) folder.projectIds.push(project.projectId)
    else found.set(root, [...(found.get(root) ?? []), project])
  }
  return [...found.values()]
}

// What needs attention, grouped by what can be done about it.
export const problemItems = (snapshot: Overview) => {
  const newer = byFolder(snapshot.rows.filter((r) => isNewerFormat(r.error)))
  return {
    roots: snapshot.projects.filter((p) => p.error && !isNewerFormat(p.error)),
    // Written by a newer version: only updating the app helps, so nothing is offered here.
    newerProjects: byRoot(
      snapshot.projects.filter((p) => isNewerFormat(p.error)),
      newer
    ),
    newer,
    duplicates: byFolder(snapshot.rows.filter((r) => r.duplicate)),
    broken: byFolder(
      snapshot.rows.filter((r) => r.error && !r.duplicate && !isNewerFormat(r.error))
    ),
    stopped: byFolder(snapshot.rows.filter((r) => r.stopped && !r.error && !r.duplicate)),
    // Looks like a game but nobody has said so yet.
    candidates: byFolder(
      snapshot.rows.filter(
        (r) =>
          r.boundary && r.boundary.state !== 'root' && r.boundary.state !== 'not-game' && r.record
      )
    ),
  }
}

// Scan messages that only say a game folder is being protected are notes, not problems.
const isNote = (text: string) => /內部不寫入|唯讀且不深入/.test(text)

export const splitMessages = (messages: string[]) => ({
  notes: messages.filter(isNote),
  others: messages.filter((text) => !isNote(text)),
})

export const problemCount = (snapshot: Overview) => {
  const { roots, duplicates, broken, stopped } = problemItems(snapshot)
  const structured = roots.length + duplicates.length + broken.length + stopped.length
  return structured || splitMessages(snapshot.problems).others.length
}

// R-543: pending game confirmations are counted separately from real errors/problems.
export const pendingCount = (snapshot: Overview) => problemItems(snapshot).candidates.length
