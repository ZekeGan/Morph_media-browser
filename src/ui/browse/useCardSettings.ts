import { type RefObject, useEffect, useMemo, useRef, useState } from 'react'

import { cardDisplay } from '../../shared/browse'
import type { Project } from '../../shared/model'
import { sameData } from '../../shared/sameData'

import type { DisplaySettings } from '../displaySaves'
import { t as tr } from '../i18n'

export type SaveDisplay = (projectId: string, settings: DisplaySettings) => Promise<boolean>
export type WaitingDisplay = (projectId: string) => DisplaySettings | undefined

const SAVE_DELAY = 300

// The CARD display settings (level, layout mode) and density (cards per row) are edited live and
// saved to the project a moment after the last change; a newer edit wins over a save still in flight.
// R-811: they are saved in the background (`save` runs one after the other), so the toolbar stays usable.
export function useCardSettings({
  project,
  deepest,
  save,
  waitingFor,
  mounted,
}: {
  project: Project
  deepest: number
  save: SaveDisplay
  // Chosen here before, and still to be saved.
  waitingFor: WaitingDisplay
  mounted: RefObject<boolean>
}) {
  const chosen = () => ({ ...project, ...waitingFor(project.projectId) })
  const [display, setDisplay] = useState(() => cardDisplay(chosen()))
  const [density, setDensity] = useState<{
    itemsPerRow: number | string
  }>(() => ({ itemsPerRow: chosen().list.itemsPerRow }))
  const [cardPending, setCardPending] = useState(false)
  const [cardSaveError, setCardSaveError] = useState('')
  const cardEdit = useRef(0)
  const validDensity =
    typeof density.itemsPerRow === 'number' &&
    Number.isInteger(density.itemsPerRow) &&
    density.itemsPerRow >= 1 &&
    density.itemsPerRow <= 6
  const liveList = validDensity
    ? { ...project.list, itemsPerRow: Number(density.itemsPerRow) }
    : project.list
  const changedCard = () => {
    cardEdit.current++
    setCardPending(true)
    setCardSaveError('')
  }
  useEffect(() => {
    if (cardPending) return
    const latest = chosen()
    const next = cardDisplay(latest)
    const level = next.level === 'all' ? 'all' : Math.min(next.level, deepest)
    const { itemsPerRow } = latest.list
    // The same objects while they say the same: the list of cards is worked out from them.
    setDisplay((shown) => (sameData(shown, { ...next, level }) ? shown : { ...next, level }))
    setDensity((shown) => (shown.itemsPerRow === itemsPerRow ? shown : { itemsPerRow }))
  }, [project.revision, deepest])
  // What is still to be saved, also for when the project is left before that.
  const unsaved = useRef<() => Promise<boolean>>(undefined)
  unsaved.current =
    cardPending && validDensity
      ? () => save(project.projectId, { cardView: display, list: liveList })
      : undefined
  useEffect(() => {
    if (!cardPending || !validDensity) return
    const edit = cardEdit.current
    const timeout = setTimeout(async () => {
      const isSaved = await unsaved.current?.()
      if (!mounted.current || edit !== cardEdit.current) return
      setCardPending(false)
      if (!isSaved) setCardSaveError(tr('顯示設定未保存，請重試'))
    }, SAVE_DELAY)
    return () => clearTimeout(timeout)
  }, [cardPending, display, density])
  useEffect(() => () => void unsaved.current?.(), [])
  return { display, setDisplay, density, setDensity, liveList, cardSaveError, changedCard }
}

const withoutDisplay = ({ revision: _revision, cardView: _view, list: _list, ...rest }: Project) =>
  rest

// R-811: the project as its cards, table and tree read it: the same object after a save of the display settings alone,
// which none of them reads, so nothing is drawn again for it. Not for saving: its number may be an old one.
export function useDrawnProject(project: Project): Project {
  const drawn = useRef(project)
  return useMemo(() => {
    if (!sameData(withoutDisplay(drawn.current), withoutDisplay(project))) drawn.current = project
    return drawn.current
  }, [project])
}
