// R-378: whether a page turn slides or the new page just appears. A reading habit, so it is kept for this computer
// and every book rather than in each book's record.
const turnMotionKey = 'morph.readerTurnMotion'

export function lastTurnMotion() {
  try {
    return localStorage.getItem(turnMotionKey) !== 'off'
  } catch {
    return true
  }
}

export function rememberTurnMotion(value: boolean) {
  try {
    localStorage.setItem(turnMotionKey, value ? 'on' : 'off')
  } catch {}
}
