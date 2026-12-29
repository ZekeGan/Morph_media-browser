import { useCallback, useEffect, useRef, useState } from 'react'

import { keepUnchanged } from './keepUnchanged'

// R-805: a list that the backend gives in batches (a folder's content, the files below a folder). The first one comes at
// once, the others when the list is scrolled to its end or when all of it is wanted.

type Source<B> = {
  // Asks for one batch; no cursor: the first.
  ask: (cursor: string | undefined) => Promise<B>
  take: (batch: B, isFirst: boolean) => void
  loading: (isLoading: boolean) => void
  fail: (reason: string) => void
  // The rest of the list is kept only for a while; after that it is read again from its start.
  expired: () => void
  // While this is true the next batch is asked for without waiting for the page to want it.
  readsOn?: () => boolean
  // Between two batches when all are read, so the page can draw.
  pause?: number
}

export function readBatches<B extends { nextCursor?: string }>(source: Source<B>) {
  let cursor: string | undefined
  let isReading = false
  let wantsAll = false
  let isStopped = false

  const goesOn = () => !isStopped && !!cursor && (wantsAll || !!source.readsOn?.())
  const read = async () => {
    isReading = true
    source.loading(true)
    try {
      do {
        const asked = cursor
        const batch = await source.ask(asked)
        if (isStopped) return
        cursor = batch.nextCursor
        source.take(batch, !asked)
        if (goesOn() && source.pause) {
          await new Promise((resolve) => setTimeout(resolve, source.pause))
        }
      } while (goesOn())
    } catch (reason) {
      if (isStopped) return
      const isExpired = !!cursor && String(reason).includes('已過期') // i18n-ignore
      cursor = isExpired ? undefined : cursor
      if (isExpired) source.expired()
      else source.fail(String(reason))
    } finally {
      isReading = false
      if (!isStopped) source.loading(false)
    }
  }
  const more = () => {
    if (cursor && !isReading && !isStopped) void read()
  }
  return {
    start: () => void read(),
    more,
    all: () => {
      wantsAll = true
      more()
    },
    stop: () => {
      isStopped = true
    },
  }
}

// R-813: puts the batches of one reading together. A list that is shown already stays as it is until as much of it has
// been read again; then the new one takes its place, so it never gets shorter on the way. Entries that did not change
// keep their objects, and the whole list does when nothing changed: nothing is drawn again then.
export function joinBatches<T, L extends { entries: T[]; notices: string[]; nextCursor?: string }>(
  shown: L | undefined,
  id: (entry: T) => string
) {
  let before = shown?.entries
  let read: L | undefined
  const isBehind = () =>
    !!before && (!read || (!!read.nextCursor && read.entries.length < before.length))
  return {
    isBehind,
    // The list to show from now on; undefined: still the one shown before.
    add: (batch: L): L | undefined => {
      read = read
        ? {
            ...batch,
            entries: [...read.entries, ...batch.entries],
            notices: [...read.notices, ...batch.notices],
          }
        : batch
      if (isBehind()) return undefined
      if (before) read = { ...read, entries: keepUnchanged(before, read.entries, id)! }
      before = undefined
      return read
    },
  }
}

// `begin` says where the batches of a list come from; undefined: there is nothing to read. It runs again when one of
// `inputs` changes, after `reload`, and when the list had expired.
export function useBatches<B extends { nextCursor?: string }>(
  begin: () => (Omit<Source<B>, 'expired'> & { all?: boolean; end?: () => void }) | undefined,
  inputs: readonly unknown[]
) {
  const [round, setRound] = useState(0)
  const reader = useRef<ReturnType<typeof readBatches> | undefined>(undefined)
  // Also what was asked for before there was a reader: the effects of what shows the list run before this one's.
  const isAllWanted = useRef(false)
  const reload = useCallback(() => setRound((value) => value + 1), [])
  useEffect(() => {
    const source = begin()
    if (!source) return
    const batches = readBatches({ ...source, expired: reload })
    reader.current = batches
    batches.start()
    if (source.all || isAllWanted.current) batches.all()
    return () => {
      batches.stop()
      source.end?.()
      reader.current = undefined
    }
  }, [...inputs, round])
  const loadMore = useCallback(() => reader.current?.more(), [])
  const loadAll = useCallback(() => {
    isAllWanted.current = true
    reader.current?.all()
  }, [])
  return { loadMore, loadAll, reload }
}
