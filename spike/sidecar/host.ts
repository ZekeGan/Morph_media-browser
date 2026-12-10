// R-626 spike: operations only the window host (Tauri) can do - native dialogs, clipboard, opening files.
// The sidecar has no window, so it asks the page over the event stream; the page's adapter runs the
// operation with Tauri's plugins and posts the result back to /host-reply.
import { randomUUID } from 'node:crypto'

type Send = (event: string, data: unknown) => void

const waiting = new Map<string, (value: unknown) => void>()
let send: Send | undefined

export function connectHost(sender: Send | undefined): void {
  send = sender
}

export function hostOperation<T>(op: string, args: Record<string, unknown> = {}): Promise<T> {
  // Measurement runs answer the folder dialog without a person (like the UI tests' dialog stub).
  if (op === 'choose' && process.env.MORPH_SPIKE_CHOOSE) {
    return Promise.resolve(process.env.MORPH_SPIKE_CHOOSE as T)
  }
  if (!send) return Promise.reject(new Error('視窗尚未連線'))
  const id = randomUUID()
  return new Promise<T>((resolve) => {
    waiting.set(id, resolve as (value: unknown) => void)
    send!('host', { id, op, args })
  })
}

export function hostReply(id: string, value: unknown): void {
  waiting.get(id)?.(value)
  waiting.delete(id)
}

export function emit(event: string, data: unknown): void {
  send?.(event, data)
}
