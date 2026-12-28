import { Button } from '@mantine/core'
import type { Dispatch, RefObject, SetStateAction } from 'react'

import type { MediaEntry } from '../../shared/explorer'

import { Icon } from '../common/icons'
import { releaseImageNode } from '../common/memoryTrim'
import { keyName } from '../common/shortcuts'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr } from '../i18n'
import type { CachedImage, Frame } from './ReaderImages'

// What is open, its place and its size, along the lower edge.
export function ReaderInfo({
  toolbar,
  webtoon,
  page,
  images,
  active,
  pageLabel,
  error,
  group,
  fitSrc,
  hdSrc,
  cache,
  setRetry,
  loading,
  openFolder,
}: {
  toolbar: boolean
  webtoon: boolean
  page: number
  images: MediaEntry[]
  active: Frame | undefined
  pageLabel: (indices: number[]) => string
  error: string
  group: number[]
  fitSrc: (entry: MediaEntry) => string
  hdSrc: (entry: MediaEntry) => string
  cache: RefObject<Map<string, CachedImage>>
  setRetry: Dispatch<SetStateAction<number>>
  loading: boolean
  openFolder: (() => void) | undefined
}) {
  return (
    <>
      {toolbar && (
        <div className="reader-info" aria-live="polite">
          <strong>
            {webtoon
              ? tr('第 {0} / {1} 頁', String(page + 1), images.length)
              : active
                ? tr('第 {0} / {1} 頁', pageLabel(active.indices), images.length)
                : ''}
          </strong>
          <span
            className="reader-image-info"
            title={active?.indices
              .map(
                (index, position) =>
                  images[index].name +
                  ' · ' +
                  active.sizes[position].width +
                  ' × ' +
                  active.sizes[position].height +
                  ' · ' +
                  images[index].mime
              )
              .join(' ｜ ')}
          >
            {webtoon ? (
              images[page]?.name
            ) : error ? (
              <span role="alert">
                {error}
                <Button
                  size="compact-xs"
                  variant="subtle"
                  onClick={() => {
                    for (const index of group) {
                      for (const url of [fitSrc(images[index]), hdSrc(images[index])]) {
                        const item = cache.current.get(url)
                        if (item) {
                          cache.current.delete(url)
                          releaseImageNode(item.image)
                        }
                      }
                    }
                    setRetry((value) => value + 1)
                  }}
                >
                  {tr('重試')}
                </Button>
              </span>
            ) : loading ? (
              tr('載入第 {0} 頁…', pageLabel(group))
            ) : (
              active?.indices
                .map(
                  (index, position) =>
                    images[index].name +
                    ' · ' +
                    active.sizes[position].width +
                    ' × ' +
                    active.sizes[position].height +
                    ' · ' +
                    images[index].mime +
                    ' · ' +
                    (images[index].size / 1024).toFixed(1) +
                    ' KB'
                )
                .join(' ｜ ')
            )}
          </span>
          {openFolder && (
            <TipIconButton
              label={tr('開啟所在資料夾')}
              tooltipProps={{ zIndex: 'var(--layer-reader-menu)' }}
              size="sm"
              variant="subtle"
              onClick={openFolder}
            >
              <Icon name="folder-go" size={14} />
            </TipIconButton>
          )}
          <span>
            {webtoon
              ? tr('Ctrl＋滾輪調整寬度 · {0} 切換條漫 · ESC 返回', keyName('read.webtoon'))
              : tr(
                  '點左右兩邊翻頁 · 滾輪縮放 · {0} 沉浸閱讀 · ESC 返回',
                  keyName('read.immersive')
                )}
          </span>
        </div>
      )}
    </>
  )
}
