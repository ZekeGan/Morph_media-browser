// Asks the backend whether it would take a request (src-tauri/core/src/requests.rs).
import { coreOperation } from './core'

export const isLibraryRequest = (request: unknown) =>
  coreOperation<boolean>('checkLibraryRequest', { request })

export const isExplorerRequest = (request: unknown) =>
  coreOperation<boolean>('checkExplorerRequest', { request })

export const isWorkspaceCommand = (request: unknown) =>
  coreOperation<boolean>('checkWorkspaceCommand', { request })
