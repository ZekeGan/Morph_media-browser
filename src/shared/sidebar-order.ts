// What a command that puts the sidebar in another order does to the settings (R-810), so the window can show it before
// it is saved. The same rules as update() in src-tauri/core/src/settings/mod.rs, which has the last word; a command it
// would refuse changes nothing here.
import type { WorkspaceCommand } from './requests'
import { sectionIds, sectionProjects, type WorkspacePrefs } from './workspace'

export type OrderCommand = Extract<
  WorkspaceCommand,
  { action: 'moveProject' | 'reorderProject' | 'reorderSections' | 'favorite' }
>

// Puts a project before another one of its section, or last.
function orderProject(
  prefs: WorkspacePrefs,
  linkedIds: string[],
  projectId: string,
  section: string,
  beforeId?: string
): WorkspacePrefs | undefined {
  const members = sectionProjects(linkedIds, prefs, section)
  if (!members.includes(projectId)) return undefined
  const others = members.filter((id) => id !== projectId)
  const place = beforeId === undefined ? others.length : others.indexOf(beforeId)
  if (place < 0) return undefined
  others.splice(place, 0, projectId)
  return { ...prefs, projectOrder: { ...prefs.projectOrder, [section]: others } }
}

export function applyOrder(
  prefs: WorkspacePrefs,
  linkedIds: string[],
  command: OrderCommand
): WorkspacePrefs {
  if (command.action === 'reorderSections') {
    const all = sectionIds(prefs)
    const { ids } = command
    const isComplete = ids.length === all.length && all.every((id) => ids.includes(id))
    return isComplete ? { ...prefs, sections: ids } : prefs
  }
  const { projectId } = command
  const placement = prefs.projects[projectId]
  if (!placement || !linkedIds.includes(projectId)) return prefs
  if (command.action === 'favorite') {
    const favorite = { ...placement, favorite: command.value }
    return { ...prefs, projects: { ...prefs.projects, [projectId]: favorite } }
  }
  if (command.action === 'reorderProject') {
    if (!sectionIds(prefs).includes(command.sectionId)) return prefs
    const { sectionId, beforeId } = command
    return orderProject(prefs, linkedIds, projectId, sectionId, beforeId) ?? prefs
  }
  const { groupId, beforeId } = command
  if (groupId !== null && !prefs.groups.some((group) => group.id === groupId)) return prefs
  const moved = {
    ...prefs,
    projects: { ...prefs.projects, [projectId]: { ...placement, groupId } },
  }
  return orderProject(moved, linkedIds, projectId, groupId ?? 'unclassified', beforeId) ?? prefs
}
