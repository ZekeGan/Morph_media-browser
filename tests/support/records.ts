// The portable records as the tests look at them: what a file says in today's format, and the rules that Rust applies
// to a record (src-tauri/core/src/records), asked one at a time.
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import type { KindSample } from '../../src/shared/kind'
import type { Cell, Project } from '../../src/shared/model'

import { coreOperation } from './core'

export async function rule<T>(name: string, value: unknown, field = ''): Promise<T> {
  const args = { do: name, value: JSON.stringify(value), field }
  return JSON.parse(await coreOperation<string>('recordRules', args)) as T
}

// The versions this build writes: the same as in src-tauri/core/src/format.rs.
export const FORMAT_VERSION = { folder: 2, details: 1, project: 4 }

// Whether Rust would keep this as a project, or as a folder's details; rejects with what is wrong.
export const validateProject = (value: unknown) => rule<null>('checkProject', value)
export const validateDetails = (value: unknown) => rule<null>('checkDetails', value)

// A record of any version in today's format, or an error when it may not be used.
export const readRecord = <T = Record<string, any>>(value: unknown) => rule<T>('read', value)

export const readJson = async (file: string): Promise<unknown> =>
  JSON.parse(await fs.readFile(file, 'utf8'))

export const fingerprint = async (file: string) =>
  createHash('sha256')
    .update(await fs.readFile(file))
    .digest('hex')

export const withoutField = (project: Project, field: string) =>
  rule<Project>('withoutField', project, field)

export const cellsWithoutField = async (cells: Cell[], field: string) =>
  (await rule<Project>('withoutField', { cells }, field)).cells

// What a scan sees directly inside a folder.
export const scanFolder = (dir: string) =>
  coreOperation<{ folders: string[]; links: string[]; contents: Required<KindSample> }>(
    'scanFolder',
    { path: path.resolve(dir), detect: true, list: true }
  )
