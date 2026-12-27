// R-748: the shuffle switch of the play queue. Pure rules only: the queue is always kept in the order it plays, and
// while shuffle is on the ids of the original order are kept beside it. What is played and the current item stay
// where they are; only what comes after the current item moves.
import { shuffled } from './album'

interface Queued {
  id: string
}

const firstUpcoming = (items: Queued[], currentId: string | undefined) =>
  items.findIndex((item) => item.id === currentId) + 1

// Without a current item in the queue everything is still to come, so everything is mixed.
export function shuffleUpcoming<T extends Queued>(
  items: T[],
  currentId: string | undefined,
  random: () => number = Math.random
): { items: T[]; original: string[] } {
  const start = firstUpcoming(items, currentId)
  return {
    items: [...items.slice(0, start), ...shuffled(items.slice(start), random)],
    original: items.map((item) => item.id),
  }
}

// What is left goes back to the original order. Items added while shuffle was on are not in `original`; they follow
// at the end, in the order they have now. Ids of removed items do no harm.
export function restoreUpcoming<T extends Queued>(
  items: T[],
  original: string[],
  currentId: string | undefined
): T[] {
  const start = firstUpcoming(items, currentId)
  const places = new Map(original.map((id, index) => [id, index]))
  const placeOf = (item: T) => places.get(item.id) ?? original.length
  return [
    ...items.slice(0, start),
    ...items.slice(start).sort((left, right) => placeOf(left) - placeOf(right)),
  ]
}
