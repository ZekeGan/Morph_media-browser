// R-664: Rust-backed test helpers for IPC shape validation (src-tauri/core/src/ipc_shape.rs).
import { coreOperation } from './core'

export const isLibraryRequest = (request: unknown) =>
  coreOperation<boolean>('checkLibraryRequest', { request })

export const isExplorerRequest = (request: unknown) =>
  coreOperation<boolean>('checkExplorerRequest', { request })

export const isWorkspaceCommand = (request: unknown) =>
  coreOperation<boolean>('checkWorkspaceCommand', { request })
