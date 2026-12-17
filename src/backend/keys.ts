// R-285: website keys, encrypted and kept in this computer's app data only. Rust does all of it (rust/core/src/keys.rs, R-644);
// the values come back here only for a request to their website.
import path from 'node:path'

import type { KeyStatus } from '../shared/keys'

import { coreOperation } from './core'

export class KeyStore {
  constructor(private root: string) {}

  private ask<T>(action: string, args: object = {}) {
    return coreOperation<T>('keys', { path: path.resolve(this.root), do: action, ...args })
  }

  // A key that can no longer be read (another Windows user) counts as not set.
  status() {
    return this.ask<Record<string, KeyStatus>>('status')
  }

  async get(site: string) {
    return (await this.ask<Record<string, string> | null>('get', { site })) ?? undefined
  }

  async set(site: string, values: Record<string, string>) {
    await this.ask('set', { site, values })
  }

  async clear(site: string) {
    await this.ask('clear', { site })
  }

  async mark(site: string, test: 'ok' | 'failed') {
    await this.ask('mark', { site, test })
  }
}
