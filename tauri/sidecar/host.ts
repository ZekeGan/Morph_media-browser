// R-628: the sidecar's two ways out. Native work (dialogs, the shell, the clipboard, DPAPI, video thumbnails) goes
// to the Tauri host: one `MORPH_HOST <json>` line on stdout, answered by one JSON line on stdin (tauri/app/src/
// native.rs). Work only the page can do (decoding a picture) and events for the page go over the page's event
// stream (/events), answered at /page-reply.
import { randomUUID } from 'node:crypto'
import readline from 'node:readline'

type Reply = { ok: boolean; value?: unknown; error?: string }
type Send = (event: string, data: unknown) => void

const waitingHost = new Map<string, (reply: Reply) => void>()
const waitingPage = new Map<
  string,
  { resolve: (value: unknown) => void; reject: (error: Error) => void }
>()
let send: Send | undefined

// stdin carries the host's answers; when it closes, the host is gone and so is the sidecar.
export function listenToHost(onClose: () => void) {
  const lines = readline.createInterface({ input: process.stdin })
  lines.on('line', (line) => {
    try {
      const { id, ...reply } = JSON.parse(line) as Reply & { id: string }
      waitingHost.get(id)?.(reply)
      waitingHost.delete(id)
    } catch {
      // Not an answer.
    }
  })
  lines.on('close', onClose)
}

export function hostOperation<T>(op: string, args: Record<string, unknown> = {}): Promise<T> {
  const id = randomUUID()
  return new Promise<T>((resolve, reject) => {
    waitingHost.set(id, (reply) =>
      reply.ok ? resolve(reply.value as T) : reject(new Error(reply.error ?? op))
    )
    process.stdout.write(`MORPH_HOST ${JSON.stringify({ id, op, args })}\n`)
  })
}

export function connectPage(sender: Send | undefined): void {
  send = sender
  if (sender) return
  for (const waiting of waitingPage.values()) waiting.reject(new Error('視窗已關閉'))
  waitingPage.clear()
}

export function pageOperation<T>(op: string, args: Record<string, unknown>): Promise<T> {
  if (!send) return Promise.reject(new Error('圖片解碼器尚未就緒'))
  const id = randomUUID()
  return new Promise<T>((resolve, reject) => {
    waitingPage.set(id, { resolve: resolve as (value: unknown) => void, reject })
    send!('page', { id, op, args })
  })
}

export function pageReply(id: string, value: unknown, error?: string): void {
  const waiting = waitingPage.get(id)
  if (!waiting) return
  waitingPage.delete(id)
  if (error) waiting.reject(new Error(error))
  else waiting.resolve(value)
}

export function emit(event: string, data: unknown): void {
  send?.(event, data ?? null)
}
