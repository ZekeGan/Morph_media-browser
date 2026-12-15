import { Loader } from '@mantine/core'

import { BrandMark } from '../common/BrandMark'
import { WindowControls } from './WindowControls'

// R-633: the window opens before the backend is ready; this stands in until then. It has no text: the language is not
// known yet. The spinner only shows when the wait is noticeable.
export function StartScreen() {
  return (
    <div className="desktop-shell start-screen">
      <header className="titlebar">
        <WindowControls />
      </header>
      <main aria-busy="true">
        <BrandMark height={34} />
        <Loader size="sm" />
      </main>
    </div>
  )
}
