// Pure problem/pending counters kept separate from ProblemsDialog so App.tsx can lazy-load the dialog (R-665).
import type { Snapshot } from '../../shared/model'
import { isNewerFormat } from '../../shared/upgrade'

type Overview = Pick<Snapshot, 'projects' | 'rows' | 'problems'>

// What needs attention, grouped by what can be done about it.
export const problemItems = (snapshot: Overview) => ({
  roots: snapshot.projects.filter((p) => p.error && !isNewerFormat(p.error)),
  // Written by a newer version: only updating the app helps, so nothing is offered here.
  newerProjects: snapshot.projects.filter((p) => isNewerFormat(p.error)),
  newer: snapshot.rows.filter((r) => isNewerFormat(r.error)),
  duplicates: snapshot.rows.filter((r) => r.duplicate),
  broken: snapshot.rows.filter((r) => r.error && !r.duplicate && !isNewerFormat(r.error)),
  stopped: snapshot.rows.filter((r) => r.stopped && !r.error && !r.duplicate),
  // Looks like a game but nobody has said so yet.
  candidates: snapshot.rows.filter(
    (r) => r.boundary && r.boundary.state !== 'root' && r.boundary.state !== 'not-game' && r.record
  ),
})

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
