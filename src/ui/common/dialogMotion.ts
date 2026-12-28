import { EASE, MOTION } from './motion'
import { isReducedMotion } from './moveItems'

// R-798: a dialog grows out of the button it was opened with and shrinks back into it. A dialog opened with the
// keyboard, or whose button is gone, only fades (the transition Mantine gives it).
const CONTROL = 'button, a, summary, [role=button], [role=menuitem], [role=option], label'
// A click that had to load something first still counts as what opened the dialog.
const RECENT = 1500

let pressed: { control: Element; at: number } | undefined
const openers = new Map<HTMLElement, Element | undefined>()

export function watchDialogOpeners(): () => void {
  const press = (event: PointerEvent) => {
    let control = (event.target as Element | null)?.closest?.(CONTROL) ?? undefined
    // The item goes with its menu; what stays is the button of the menu.
    const menu = control?.closest('[role=menu]')
    if (menu) {
      control = document.getElementById(menu.getAttribute('aria-labelledby') ?? '') ?? control
    }
    pressed = control && { control, at: performance.now() }
  }
  const forget = (event: KeyboardEvent) => {
    if (!['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) pressed = undefined
  }
  window.addEventListener('pointerdown', press, true)
  window.addEventListener('keydown', forget, true)
  return () => {
    window.removeEventListener('pointerdown', press, true)
    window.removeEventListener('keydown', forget, true)
  }
}

const dialogsInPage = () => [...document.querySelectorAll<HTMLElement>('.mantine-Modal-content')]

// Where the dialog is small enough to lie in its button.
function inOpener(dialog: HTMLElement, opener: Element | undefined): string | undefined {
  const button = opener?.isConnected ? opener.getBoundingClientRect() : undefined
  const isInView =
    !!button?.width &&
    button.bottom > 0 &&
    button.top < innerHeight &&
    opener!.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
  if (!isInView) return undefined
  const box = dialog.getBoundingClientRect()
  const x = button.left + button.width / 2 - (box.left + box.width / 2)
  const y = button.top + button.height / 2 - (box.top + box.height / 2)
  const scale = Math.min(0.5, Math.max(0.05, button.width / box.width))
  return `translate(${x}px, ${y}px) scale(${scale})`
}

// Only the way; how it fades is the transition of the dialog itself.
function play(dialog: HTMLElement, away: string, isOpening: boolean) {
  dialog.animate(
    {
      transform: isOpening ? [away, 'none'] : ['none', away],
      transformOrigin: ['center', 'center'],
    },
    { duration: MOTION, easing: EASE, fill: isOpening ? 'none' : 'forwards' }
  )
}

export function dialogEnters() {
  const known = dialogsInPage()
  for (const dialog of openers.keys()) if (!dialog.isConnected) openers.delete(dialog)
  const dialog = known.filter((one) => !openers.has(one)).at(-1)
  if (!dialog) return
  const opener =
    pressed && performance.now() - pressed.at < RECENT && !dialog.contains(pressed.control)
      ? pressed.control
      : undefined
  pressed = undefined
  openers.set(dialog, opener)
  // A dialog that stays in the page while closed still has its way back on it.
  for (const old of dialog.getAnimations()) if (!(old instanceof CSSTransition)) old.cancel()
  if (isReducedMotion()) return
  // Still at the small size of its own transition: that one is measured away.
  dialog.style.transition = 'none'
  const own = dialog.style.transform
  dialog.style.transform = 'none'
  const away = inOpener(dialog, opener)
  dialog.style.transform = own
  dialog.style.transition = ''
  if (away) play(dialog, away, true)
}

let leftAt: CSSNumberish | null = null

// The dialog on top closes first. Its backdrop calls this in the same frame as the dialog itself; the second call must
// not take the dialog under it.
export function dialogLeaves() {
  const now = document.timeline.currentTime
  if (now !== null && now === leftAt) return
  leftAt = now
  const dialog = dialogsInPage()
    .filter((one) => openers.has(one))
    .at(-1)
  if (!dialog) return
  const away = isReducedMotion() ? undefined : inOpener(dialog, openers.get(dialog))
  openers.delete(dialog)
  if (away) play(dialog, away, false)
}
