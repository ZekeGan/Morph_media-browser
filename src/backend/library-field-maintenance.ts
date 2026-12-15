import { fingerprint, safePath } from './files'
import type { Library } from './library'
import { applyMaintenance, type Change, type ManagedFile } from './maintenance'

// R-366: a file is fingerprinted before it is read and checked again after, so a plan never pairs old content with the
// hash of a file saved in between (applying it would undo that save).
export async function stableRead<T>(
  file: string,
  read: () => Promise<T>
): Promise<{ value: T; hash: string }> {
  const hash = await fingerprint(file)
  const value = await read()
  if ((await fingerprint(file)) !== hash) throw new Error('資料正在變更，請稍後再預覽')
  return { value, hash }
}

export type FieldPlan = {
  changes: Change[]
  guards: ManagedFile[]
  refs: string
  scope: string
}

// Shared guarded execution for field deletion and date-unification plans (R-586): verifies scope, fingerprints, and
// protected-game ancestors before and during maintenance, writes a recovery copy, then rescans.
export async function executeFieldPlan(
  ex: Library,
  token: string,
  plan: FieldPlan | undefined,
  messages: {
    expired: string
    changed: string
    protectedChanged: string
  },
  extraCheck?: () => Promise<void>
) {
  if (!plan || plan.refs !== JSON.stringify(ex.refs) || plan.scope !== ex.fieldScope()) {
    throw new Error(messages.expired)
  }
  const check = async () => {
    if (extraCheck) await extraCheck()
    for (const guard of plan.guards) {
      await safePath(guard.root, guard.path)
      if ((await fingerprint(guard.path)) !== guard.hash) {
        throw new Error(messages.changed)
      }
    }
    for (const root of new Set(plan.changes.map((change) => change.root))) {
      if (await ex.protectedAncestor(root)) throw new Error(messages.protectedChanged)
    }
  }
  await check()
  const recovery = await ex.maintenanceRecovery(
    token,
    ex.refs.map((ref) => ref.root)
  )
  await applyMaintenance(
    plan.changes,
    recovery,
    ex.userData,
    ex.refs.map((ref) => ref.root),
    check
  )
  await ex.scan()
  return recovery
}
