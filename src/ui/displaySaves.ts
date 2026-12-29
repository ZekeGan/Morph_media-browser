// R-811: the card display settings of a project (`cardView`, `list`) are saved in the background, while the app stays
// usable. A save sends the whole project with its number (`revision`), so this file keeps such a save and the other
// requests from getting in each other's way: one runs after the other, a background save starts from the newest project
// any answer brought, and a project changed from the copy before a background save is taken along to the number after it.
import type { Project, Request, Response, Snapshot } from '../shared/model'
import { sameData } from '../shared/sameData'

export type DisplaySettings = Pick<Project, 'cardView' | 'list'>

const displayOf = ({ cardView, list }: Project): DisplaySettings => ({ cardView, list })

const saveKey = (projectId: string, revision: number) => projectId + '/' + revision

export class DisplaySaves {
  private lastRequest: Promise<unknown> = Promise.resolve()
  private newestGeneration = 0
  private newestProjects = new Map<string, Project>()
  // The number after each background save, by the project and the number before it.
  private readonly saves = new Map<string, number>()
  private readonly waitingSettings = new Map<string, DisplaySettings>()

  // Starts once every request before it has its answer.
  runInTurn<T>(request: () => Promise<T>): Promise<T> {
    const answer = this.lastRequest.then(request)
    this.lastRequest = answer.catch(() => {})
    return answer
  }

  noteSnapshot({ generation, projects }: Snapshot) {
    if (generation !== undefined) {
      if (generation <= this.newestGeneration) return
      this.newestGeneration = generation
    }
    const known = this.newestProjects
    this.newestProjects = new Map()
    for (const { projectId, project } of projects) {
      if (project) this.newestProjects.set(projectId, project)
    }
    // Put back from a backup, or gone and perhaps linked again from a copy: a number no longer means the same project.
    for (const [projectId, { revision }] of known) {
      if ((this.newestProjects.get(projectId)?.revision ?? -1) < revision) this.saves.clear()
    }
  }

  // What was chosen but is not saved yet, as during a scan. The project drawn does not have it, so a project that is left
  // and opened again meanwhile has to ask for it, or its next save would put the older choice back.
  waitingFor(projectId: string): DisplaySettings | undefined {
    return this.waitingSettings.get(projectId)
  }

  // The snapshot after the save, or undefined where nothing had to be written.
  save(
    projectId: string,
    settings: DisplaySettings,
    request: (request: Request) => Promise<Response>
  ): Promise<Snapshot | undefined> {
    this.waitingSettings.set(projectId, settings)
    const saved = this.runInTurn(async () => {
      for (let isSecondTry = false; ; isSecondTry = true) {
        const before = this.newestProjects.get(projectId)
        if (!before || sameData(displayOf(before), settings)) return undefined
        try {
          const project = { ...before, ...settings }
          const { snapshot } = await request({ action: 'saveProject', project })
          this.noteSnapshot(snapshot)
          const after = snapshot.projects.find((link) => link.projectId === projectId)?.project
          if (after) this.saves.set(saveKey(projectId, before.revision), after.revision)
          return snapshot
        } catch (error) {
          if (isSecondTry) throw error
          // The project may have been changed past this window: the settings then go into that one.
          this.noteSnapshot((await request({ action: 'snapshot' })).snapshot)
          if (this.newestProjects.get(projectId)?.revision === before.revision) throw error
        }
      }
    })
    return saved.finally(() => {
      if (this.waitingSettings.get(projectId) === settings) this.waitingSettings.delete(projectId)
    })
  }

  // A project about to be saved whole, made from an older copy: where background saves are all that happened to it since,
  // it takes the newest number. How the cards are shown is only ever changed here, so that always comes from the newest
  // project. Any other change in between leaves the copy as it is, for the backend to refuse.
  rebase(project: Project): Project {
    const newest = this.newestProjects.get(project.projectId)
    if (!newest) return project
    let { revision } = project
    while (revision !== newest.revision) {
      const next = this.saves.get(saveKey(project.projectId, revision))
      if (next === undefined) return project
      revision = next
    }
    const isCurrent = revision === project.revision
    if (isCurrent && sameData(displayOf(project), displayOf(newest))) return project
    return { ...project, ...displayOf(newest), revision }
  }
}
