// C-155: file work done by Rust (rust/core): the window host answers it for the sidecar. One request is one line
// `MORPH_HOST {"id","op","args"}` to the host; its answer is one JSON line, followed by raw bytes when it names
// `bytes`; long work sends {"id","event"} lines first (rust/core/src/host.rs). Without a window (unit tests) the small
// program morph-core answers the same lines.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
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
  // The computer said no (a locked file, a busy disk), not the file's content.
  system?: boolean
  // There is no such file or folder.
  gone?: boolean
  event?: never
}

// Like any system error it carries a code, so nothing keeps it as what a file says.
const closed = (): NodeJS.ErrnoException =>
  Object.assign(new Error('視窗已關閉'), { code: 'EHOST', unanswered: true })

// Whether a request may have been carried out all the same: the host went away before it answered.
export const unanswered = (error: unknown) =>
  (error as { unanswered?: boolean } | undefined)?.unanswered === true

export function coreError({ error, system, gone }: Pick<Message, 'error' | 'system' | 'gone'>) {
  const code = gone ? 'ENOENT' : system ? 'EHOST' : undefined
  return Object.assign(new Error(error ?? ''), code ? { code } : {})
}

export class HostLine {
  private waiting = new Map<string, Waiting>()
  private gone = false

  // other: a message that answers no request.
  constructor(
    private write: (line: string) => void,
    private other: (message: Record<string, unknown>) => void = () => {}
  ) {}

  ask<T>(op: string, args: object, onEvent?: (event: never) => void): Promise<T> {
    // Nobody answers any more; work that ends after the window must fail, not wait.
    if (this.gone) return Promise.reject(closed())
    const id = randomUUID()
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject, onEvent })
      // U+2028 and U+2029 (they may be in a name) are written escaped, so a reader that splits lines at them too
      // still gets one line; the JSON says the same.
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

  // Reads the host's answers. Split at \n only: readline also splits at U+2028 and U+2029, which may be in a name.
  listen(input: Readable) {
    let parts: Buffer[] = []
    let size = 0
    // The message whose bytes are coming, and how many.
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
      // Not a message from the host.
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

// Built by `pnpm test`. other: a message that answers no request. It must not keep a finished test running, so it only counts as work while a request waits.
export function coreWithoutWindow(
  other?: (message: Record<string, unknown>) => void
): CoreOperation {
  const child = spawn(path.resolve('rust/target/debug/morph-core.exe'), {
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

export const coreOperation: CoreOperation = (op, args, onEvent) =>
  (operation ??= coreWithoutWindow())(op, args, onEvent)
