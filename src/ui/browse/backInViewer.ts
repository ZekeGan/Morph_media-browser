const anyShown = (selector: string) =>
  Array.from(document.querySelectorAll(selector)).some(
    (node) => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden'
  )

// R-537: while a reader or player fills the view, the mouse's Back button does what Esc does there (leaving
// immersive reading first, then the reader).
export const backInViewer = () => {
  if (!anyShown('.reader,.media-viewer-shell,.document-viewer')) return false
  if (
    !anyShown(
      '.mantine-Drawer-content,.mantine-Modal-content,.mantine-Menu-dropdown,.mantine-Select-dropdown,.mantine-Popover-dropdown'
    )
  ) {
    const focused =
      document.activeElement instanceof HTMLElement ? document.activeElement : document.body
    focused.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    )
  }
  return true
}
