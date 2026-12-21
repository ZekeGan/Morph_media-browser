// R-660: test client for src-tauri/core (morph-core.exe). Talks directly to the compiled Rust binary over stdin/stdout.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Readable } from 'node:stream'

type Waiting = {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  onEvent?: (event: never) => void
}

type Message = {
  id?: string
  ok?: boolean
  value?: unknown
  bytes?: number
  error?: string
  system?: boolean
  gone?: boolean
  event?: never
}

const closed = (): NodeJS.ErrnoException =>
  Object.assign(new Error('視窗已關閉'), { code: 'EHOST', unanswered: true })

export const unanswered = (error: unknown) =>
  (error as { unanswered?: boolean } | undefined)?.unanswered === true

export function coreError({ error, system, gone }: Pick<Message, 'error' | 'system' | 'gone'>) {
  const code = gone ? 'ENOENT' : system ? 'EHOST' : undefined
  return Object.assign(new Error(error ?? ''), code ? { code } : {})
}

export class HostLine {
  private waiting = new Map<string, Waiting>()
  private gone = false

  constructor(
    private write: (line: string) => void,
    private other: (message: Record<string, unknown>) => void = () => {}
  ) {}

  ask<T>(op: string, args: object, onEvent?: (event: never) => void): Promise<T> {
    if (this.gone) return Promise.reject(closed())
    const id = randomUUID()
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject, onEvent })
      const message = JSON.stringify({ id, op, args }).replace(
        /[\u2028\u2029]/g,
        (mark) => '\\u' + mark.charCodeAt(0).toString(16)
      )
      this.write(`MORPH_HOST ${message}\n`)
    })
  }

  get busy() {
    return this.waiting.size > 0
  }

  close() {
    this.gone = true
    for (const { reject } of this.waiting.values()) reject(closed())
    this.waiting.clear()
  }

  listen(input: Readable) {
    let parts: Buffer[] = []
    let size = 0
    let pending: Message | undefined
    let wanted = 0
    const take = (chunk: Buffer) => {
      const whole = parts.length ? Buffer.concat([...parts, chunk]) : chunk
      parts = []
      size = 0
      return whole
    }
    const keep = (chunk: Buffer) => {
      if (chunk.length) parts.push(chunk)
      size += chunk.length
    }
    input.on('data', (data: Buffer) => {
      let chunk = data
      for (;;) {
        if (pending) {
          const missing = wanted - size
          if (chunk.length < missing) return keep(chunk)
          this.answer(pending, take(chunk.subarray(0, missing)))
          pending = undefined
          chunk = chunk.subarray(missing)
        }
        const end = chunk.indexOf(10)
        if (end < 0) return keep(chunk)
        const message = this.parse(take(chunk.subarray(0, end)))
        chunk = chunk.subarray(end + 1)
        if (message && typeof message.bytes === 'number') {
          pending = message
          wanted = message.bytes
        } else if (message) this.answer(message)
      }
    })
  }

  private parse(line: Buffer): Message | undefined {
    try {
      return JSON.parse(line.toString('utf8')) as Message
    } catch {
      return undefined
    }
  }

  private answer(message: Message, bytes?: Buffer) {
    const waiting = message.id ? this.waiting.get(message.id) : undefined
    if (!waiting) {
      if (!message.id) this.other(message)
      return
    }
    if (message.event !== undefined) return waiting.onEvent?.(message.event)
    this.waiting.delete(message.id!)
    if (message.ok) {
      const both = bytes && message.value !== undefined
      return waiting.resolve(both ? { value: message.value, bytes } : (bytes ?? message.value))
    }
    waiting.reject(coreError(message))
  }
}

export type CoreOperation = <T>(
  op: string,
  args: object,
  onEvent?: (event: never) => void
) => Promise<T>

let operation: CoreOperation | undefined

export function setCoreOperation(ask: CoreOperation) {
  operation = ask
}

export function coreBinary(): string {
  const targetDir = path.resolve(process.env.CARGO_TARGET_DIR || 'src-tauri/target')
  const candidates = [
    path.join(targetDir, 'debug', 'morph-core.exe'),
    path.join(targetDir, 'release-fast', 'morph-core.exe'),
    path.join(targetDir, 'release', 'morph-core.exe'),
  ]
  let best = candidates[0]
  let bestMtime = 0
  for (const file of candidates) {
    try {
      const mtime = fs.statSync(file).mtimeMs
      if (mtime > bestMtime) {
        bestMtime = mtime
        best = file
      }
    } catch {
      // ignore missing build profile
    }
  }
  return best
}

export function coreWithoutWindow(
  other?: (message: Record<string, unknown>) => void
): CoreOperation {
  const child = spawn(coreBinary(), {
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
  })
  const line = new HostLine((text) => child.stdin.write(text), other)
  child.on('error', () => line.close())
  child.on('exit', () => line.close())
  child.stdin.on('error', () => {})
  line.listen(child.stdout)
  const handles = [child, child.stdin, child.stdout] as unknown as {
    ref(): void
    unref(): void
  }[]
  for (const handle of handles) handle.unref()
  return async (op, args, onEvent) => {
    for (const handle of handles) handle.ref()
    try {
      return await line.ask(op, args, onEvent)
    } finally {
      if (!line.busy) for (const handle of handles) handle.unref()
    }
  }
}

export const coreOperation: CoreOperation = (op, args, onEvent) => {
  if (!operation) setCoreOperation(coreWithoutWindow())
  return operation!(op, args, onEvent)
}
