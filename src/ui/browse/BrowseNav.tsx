import { Menu, Tooltip } from '@mantine/core'
import { type ReactElement, useLayoutEffect, useRef, useState } from 'react'

import type { FolderRow } from '../../shared/model'

import { Icon } from '../common/icons'
import { useChangedKeys, withKey } from '../common/shortcuts'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr } from '../i18n'

const SEPARATOR = String.fromCharCode(92)

// The path part of the main toolbar: back and forward through visited places, the clickable path, and a count.
// R-578: it always sits in the toolbar row, so the toolbar never wraps. Every folder of the path shrinks (ellipsis,
// full name on hover) and stays clickable; only when names get too short do the folders after the root fold, nearest
// the root first, behind a "…" button whose menu lists the whole path.
export function BrowseNav({
  ready,
  busy,
  history,
  navHistory,
  crumbs,
  title,
  open,
  openConfig,
  summary,
}: {
  ready: boolean
  busy: boolean
  history: { items: string[]; index: number }
  navHistory: (delta: number) => void
  crumbs: FolderRow[]
  // The full path of the place shown.
  title: string
  open: (id: string) => void
  openConfig: (id: string) => void
  // "N 筆 · …", shown only in the folders view.
  summary?: string
}) {
  useChangedKeys()
  // The order folders fold in: those between the root and the parent first (nearest the root first), then the
  // parent, then the root. The current folder never folds.
  const last = crumbs.length - 1
  const between = Array.from({ length: Math.max(0, last - 2) }, (_, k) => k + 1)
  const foldOrder = last < 1 ? [] : last === 1 ? [0] : [...between, last - 1, 0]
  // How many folders are folded, and a count of measurements, so a new width measures again even when nothing was
  // folded before.
  const [fold, setFold] = useState({ count: 0, pass: 0 })
  const folded = fold.count
  const pathBox = useRef<HTMLElement>(null)
  const pathKey = crumbs.map((r) => r.rowId).join('|')
  // A new path or a new width starts unfolded; while the path overflows, one more folder folds (all before paint).
  useLayoutEffect(() => {
    const node = pathBox.current
    if (!node) return
    // The room the path may take is what its toolbar group gives it, so that group's width is what is watched.
    const room = node.parentElement ?? node
    let width = room.clientWidth
    const observer = new ResizeObserver(() => {
      if (room.clientWidth === width) return
      width = room.clientWidth
      setFold((now) => ({ count: 0, pass: now.pass + 1 }))
    })
    observer.observe(room)
    setFold((now) => ({ count: 0, pass: now.pass + 1 }))
    return () => observer.disconnect()
  }, [pathKey])
  // One more folder folds while a name is cut to less than about four letters or the path does not fit.
  useLayoutEffect(() => {
    const node = pathBox.current
    // Every folder in foldOrder, then the "…" itself.
    const maxFold = foldOrder.length ? foldOrder.length + 1 : 0
    if (!node || folded >= maxFold) return
    const squeezed = [
      ...node.querySelectorAll<HTMLElement>('.breadcrumb-item > .breadcrumb-link'),
    ].some((link) => link.scrollWidth > link.clientWidth + 1 && link.clientWidth < 56)
    if (squeezed || node.scrollWidth > node.clientWidth + 1) {
      setFold((now) => ({ ...now, count: now.count + 1 }))
    }
  })
  const hiddenIndexes = new Set(foldOrder.slice(0, folded))
  // The last step, after every other folder: the "…" goes too, leaving only the current folder (its menu has all).
  const moreHidden = folded > foldOrder.length
  // R-578: clicking the current folder or "…" opens the whole path, from the root down; any folder in it opens.
  const pathMenu = (target: ReactElement) => (
    <Menu position="bottom-start" shadow="md">
      <Menu.Target>{target}</Menu.Target>
      <Menu.Dropdown>
        {crumbs.map((r, i) => (
          <Menu.Item
            key={r.rowId}
            title={r.path}
            style={{ paddingInlineStart: 10 + i * 12 }}
            leftSection={<Icon name={i === last ? 'check' : 'folder'} size={14} />}
            onClick={() => i < last && open(r.rowId)}
          >
            {r.name}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  )
  const rootHidden = hiddenIndexes.has(0)
  const crumb = (r: FolderRow, i: number) => {
    const current = i === last
    if (hiddenIndexes.has(i)) return null
    return (
      <span key={r.rowId} className="breadcrumb-item">
        {i > 0 && (!moreHidden || crumbs.slice(0, i).some((_, k) => !hiddenIndexes.has(k))) && (
          <span className="breadcrumb-separator" aria-hidden="true">
            {SEPARATOR}
          </span>
        )}
        {current ? (
          pathMenu(
            <button
              aria-current="page"
              className="breadcrumb-current"
              title={r.path}
              disabled={busy}
              onContextMenu={(e) => {
                e.preventDefault()
                openConfig(r.rowId)
              }}
            >
              <span className="breadcrumb-current-name">{r.name}</span>
              <Icon name="chevron-down" size={12} />
            </button>
          )
        ) : (
          <button
            className="breadcrumb-link"
            title={r.path}
            disabled={busy}
            onClick={() => open(r.rowId)}
            onContextMenu={(e) => {
              e.preventDefault()
              openConfig(r.rowId)
            }}
          >
            {r.name}
          </button>
        )}
      </span>
    )
  }
  return (
    <div className="toolbar-nav">
      <TipIconButton
        label={withKey(tr('返回上一個瀏覽位置'), 'browse.back')}
        aria-label={tr('返回')}
        disabled={!ready || !history.index || busy}
        variant="subtle"
        color="gray"
        onClick={() => navHistory(-1)}
      >
        <Icon name="arrow-left" />
      </TipIconButton>
      <TipIconButton
        label={withKey(tr('前進至下一個瀏覽位置'), 'browse.forward')}
        className="toolbar-forward"
        aria-label={tr('前進')}
        disabled={!ready || history.index >= history.items.length - 1 || busy}
        variant="subtle"
        color="gray"
        onClick={() => navHistory(1)}
      >
        <Icon name="arrow-right" />
      </TipIconButton>
      <nav ref={pathBox} className="breadcrumb-path" aria-label={tr('資料夾路徑')} title={title}>
        {crumbs.slice(0, 1).map(crumb)}
        {folded > 0 && !moreHidden && (
          <span className="breadcrumb-item breadcrumb-more">
            {!rootHidden && (
              <span className="breadcrumb-separator" aria-hidden="true">
                {SEPARATOR}
              </span>
            )}
            {pathMenu(
              <Tooltip label={tr('完整路徑')} withArrow>
                <button className="breadcrumb-link" aria-label={tr('完整路徑')} disabled={busy}>
                  …
                </button>
              </Tooltip>
            )}
          </span>
        )}
        {crumbs.slice(1).map((r, i) => crumb(r, i + 1))}
      </nav>
      {summary !== undefined && (
        <small className="view-count" title={tr('Ctrl／Shift 點選可多選資料夾，再批次指定類型')}>
          {summary}
        </small>
      )}
    </div>
  )
}
