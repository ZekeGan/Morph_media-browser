import { useCallback, useEffect, useRef, useState } from 'react'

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
  // Between two batches when all are read, so the page can draw.
  pause?: number
}

export function readBatches<B extends { nextCursor?: string }>(source: Source<B>) {
  let cursor: string | undefined
  let isReading = false
  let wantsAll = false
  let isStopped = false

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
        if (cursor && wantsAll && source.pause) {
          await new Promise((resolve) => setTimeout(resolve, source.pause))
        }
      } while (!isStopped && cursor && wantsAll)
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

// `begin` empties the list and says where its batches come from; undefined: there is nothing to read. It runs again when
// one of `inputs` changes, after `reload`, and when the list had expired.
export function useBatches<B extends { nextCursor?: string }>(
  begin: () => (Omit<Source<B>, 'expired'> & { all?: boolean; end?: () => void }) | undefined,
  inputs: readonly unknown[]
) {
  const [round, setRound] = useState(0)
  const reader = useRef<ReturnType<typeof readBatches> | undefined>(undefined)
  const reload = useCallback(() => setRound((value) => value + 1), [])
  useEffect(() => {
    const source = begin()
    if (!source) return
    const batches = readBatches({ ...source, expired: reload })
    reader.current = batches
    batches.start()
    if (source.all) batches.all()
    return () => {
      batches.stop()
      source.end?.()
      reader.current = undefined
    }
  }, [...inputs, round])
  const loadMore = useCallback(() => reader.current?.more(), [])
  const loadAll = useCallback(() => reader.current?.all(), [])
  return { loadMore, loadAll, reload }
}
