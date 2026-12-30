import {
  Badge,
  Button,
  Checkbox,
  Group,
  Popover,
  Select,
  Stack,
  Text,
  TextInput,
} from '@mantine/core'
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'

import type {
  ExplorerRequest,
  ExplorerResponse,
  MetadataCandidate,
  MetadataPreview,
  MetadataVersion,
} from '../../shared/explorer'
import { keySite, type KeyStatus } from '../../shared/keys'
import type { FolderKind } from '../../shared/kind'
import { localeOptions } from '../../shared/locales'
import type { FolderRow } from '../../shared/model'
import { errorMessage } from '../../shared/notifications'
import {
  defaultSearchSources,
  isSearchSource,
  metadataSources,
  searchableSources,
  type SearchSourceId,
  sourceForUrl,
} from '../../shared/sources'

import { folderCoverAsset } from '../cells/folderCover'
import { Banner } from '../common/Banner'
import { Details, Fold, FoldArrow, FoldIn } from '../common/Fold'
import { Icon } from '../common/icons'
import { useSteadyLoading } from '../common/loadingFeedback'
import { importedFieldLabels } from '../editor/importedFieldLabels'
import { t as tr } from '../i18n'

type Run = (request: ExplorerRequest) => Promise<ExplorerResponse | undefined>

// R-830: the cover the user wants for the folder. It outlives a change of version, whatever pictures that one has.
type CoverWish = 'version' | 'album' | 'keep'
// The picture of the preview that answers the wish: the website's (of an album without a version: the album's), the
// album's own one beside it (R-449), or none.
type CoverChoice = 'image' | 'album' | 'keep'

const coverChoice = (preview: MetadataPreview, wish: CoverWish): CoverChoice => {
  if (wish === 'keep' || (!preview.image && !preview.albumImage)) return 'keep'
  return preview.albumImage && (wish === 'album' || !preview.image) ? 'album' : 'image'
}

// The import draft lives in the folder panel, so switching tabs keeps the pasted address and the preview.
export function useSourceImport() {
  const [source, setSource] = useState('')
  const [preview, setPreview] = useState<MetadataPreview>()
  const [keys, setKeys] = useState<string[]>([])
  const [cover, setCover] = useState<CoverWish>('keep')
  // R-422: positions of the source's pictures picked for import (none by default).
  const [images, setImages] = useState<number[]>([])
  const [result, setResult] = useState('')
  const [replace, setReplace] = useState(false)
  return {
    source,
    setSource,
    preview,
    setPreview,
    keys,
    setKeys,
    cover,
    setCover,
    images,
    setImages,
    result,
    setResult,
    replace,
    setReplace,
  }
}

export type SourceImport = ReturnType<typeof useSourceImport>

// "Fill in from a website": paste an address, preview what the site has, pick the fields to import.
// R-420: preview values that are notes, not data to import.
const noteKeys = ['COVER_STATUS', 'LANGUAGE_NOTICE']

// The notice value is "<preferred language ids>|<script of the text>".
function languageNotice(value: unknown) {
  const [ids, script] = String(value ?? '').split('|')
  if (!ids || !script) return undefined
  const names = Object.fromEntries(localeOptions.map((option) => [option.value, option.label]))
  const found = { ja: tr('日文'), ko: tr('韓文'), zh: tr('中文'), latin: tr('拉丁字母的語言') }[
    script
  ]
  return found
    ? tr(
        '這個來源沒有{0}的資料，顯示的是{1}',
        ids
          .split(',')
          .map((id) => names[id] ?? id)
          .join('、'),
        found
      )
    : undefined
}

// R-828: true once something has been waited for so long that the user should hear what it is.
const WAITING_LONG = 3000

function useWaitingLong(waiting: boolean) {
  const [long, setLong] = useState(false)
  useEffect(() => {
    if (!waiting) return
    const timer = window.setTimeout(() => setLong(true), WAITING_LONG)
    return () => {
      window.clearTimeout(timer)
      setLong(false)
    }
  }, [waiting])
  return waiting && long
}

export function FolderSourceImport({
  importer,
  row,
  busy,
  disabled,
  fieldDirty,
  kind,
  run,
  setError,
  openSignal = 0,
  rightSlot,
}: {
  importer: SourceImport
  row: FolderRow
  busy: boolean
  disabled: boolean
  fieldDirty: boolean
  kind: FolderKind
  run: Run
  setError: (error: string) => void
  // R-549: incremented when a "still to add" button asks to open the import area.
  openSignal?: number
  rightSlot?: ReactNode
}) {
  const sourceLabels = importedFieldLabels()
  // R-449: MusicBrainz keeps the album's first release date apart from the version's own date.
  const fieldLabel = (key: string) =>
    preview?.provider === 'musicbrainz' && key === 'RELEASE_DATE'
      ? tr('最早發行日')
      : (sourceLabels[key] ?? key)
  const { source, setSource, preview, setPreview, keys, setKeys, cover, setCover } = importer
  const { images, setImages } = importer
  // A cover the folder already has is only replaced when the user picks another.
  const ownCover = !!folderCoverAsset(row)
  // R-511: sources only offer screenshots now.
  const imageLabel = (image: { n?: number }) => tr('截圖 {0}', image.n ?? 0)
  // R-562: single smart input holds either a search keyword (defaults to folder name) or a pasted URL/App ID.
  const [searching, setSearching] = useState(false)
  // The name being searched: another one can be searched without waiting for a slow source (R-828).
  const [asking, setAsking] = useState('')
  const [previewing, setPreviewing] = useState(false)
  const [applying, setApplying] = useState(false)
  const lookupSpinning = useSteadyLoading((searching && asking === source.trim()) || previewing)
  const applySpinning = useSteadyLoading(applying)
  const [found, setFound] = useState<{
    list: MetadataCandidate[]
    failed: string[]
    reasons: Record<string, string>
    asked: number
    // R-828: the sources that have not answered yet.
    waiting: string[]
  }>()
  const waitingLong = useWaitingLong(!!found?.waiting.length)
  const searchSeqRef = useRef(0)
  const touchedKindsRef = useRef<Set<FolderKind>>(new Set())
  const workspaceLoadRef = useRef<Promise<
    Partial<Record<FolderKind, SearchSourceId[]>> | undefined
  > | null>(null)
  // R-549: collapsed to a compact action bar by default; opens on click, via todo shortcut, or while active.
  const [expanded, setExpanded] = useState(false)
  useEffect(() => {
    searchSeqRef.current += 1
    setSearching(false)
    setSource(row.name)
    setFound(undefined)
    setExpanded(false)
  }, [row.rowId])
  useEffect(() => {
    if (openSignal > 0) setExpanded(true)
  }, [openSignal])
  const shown = expanded || !!preview || !!found || !!importer.result
  const sourceName = (id: string) => metadataSources.find((item) => item.id === id)?.name ?? id
  // R-424: which sources a name search asks. The choice is kept per folder kind on this computer (workspace prefs);
  // until the user has chosen for a kind, the kind's defaults are ticked. TMDB and SteamGridDB need the user's own key.
  const [savedByKind, setSavedByKind] = useState<Partial<Record<FolderKind, SearchSourceId[]>>>({})
  const [searchKeys, setSearchKeys] = useState<Record<string, KeyStatus>>()
  useEffect(() => {
    let alive = true
    const load = window.desktop
      .workspace()
      .then((state) => {
        const map = state.prefs.searchSources ?? {}
        if (alive) {
          // R-649: what the user ticked while this was being read stays; keep other kinds cached so switching avoids
          // falling back to defaults (which could otherwise query unselected sources).
          setSavedByKind((prev) => {
            const merged: Partial<Record<FolderKind, SearchSourceId[]>> = { ...prev }
            for (const k of Object.keys(map) as FolderKind[]) {
              if (!touchedKindsRef.current.has(k) && map[k] !== undefined) {
                merged[k] = map[k]
              }
            }
            return merged
          })
        }
        return map
      })
      .catch(() => undefined)
    workspaceLoadRef.current = load
    void window.explorer
      .request({ action: 'keyStatus' })
      .then((result) => alive && setSearchKeys(result.keys ?? {}))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [kind])
  const saved = savedByKind[kind]
  const needsKey = (id: string) =>
    (id === 'tmdb' || id === 'steamgriddb') && !!searchKeys && !searchKeys[id]?.set
  const chosen = (saved ?? defaultSearchSources(kind)).filter((id) => !needsKey(id))
  const keyless = searchableSources.filter(needsKey)
  // R-443: the button says which sources are ticked (the first name, then "+N"); its tooltip lists them all.
  const chosenLabel = chosen.length
    ? sourceName(chosen[0]) + (chosen.length > 1 ? ' +' + (chosen.length - 1) : '')
    : tr('未選來源')
  const sourceGroups: { label: string; ids: SearchSourceId[] }[] = [
    {
      label: tr('一般'),
      ids: [
        'vndb',
        'musicbrainz',
        'anilist',
        'bangumi',
        'steam',
        'dlsite',
        'mangadex',
        'kitsu',
        'mangaupdates',
        'googlebooks',
        'openlibrary',
        'narou',
        'itunes',
        'deezer',
        'wikidata',
        'commons',
      ],
    },
    { label: tr('需要金鑰'), ids: ['tmdb', 'steamgriddb'] },
    { label: tr('成人向'), ids: ['nhentai'] },
  ]
  const tick = (id: SearchSourceId, on: boolean) =>
    chooseSources(on ? [...chosen, id] : chosen.filter((item) => item !== id))
  const chooseSources = (value: string[]) => {
    const next = [...new Set(value.filter(isSearchSource))]
    touchedKindsRef.current.add(kind)
    searchSeqRef.current += 1
    setSearching(false)
    setSavedByKind((prev) => ({ ...prev, [kind]: next }))
    setFound((prev) => {
      if (!prev) return prev
      const allowed = new Set<string>(next)
      const failed = prev.failed.filter((id) => allowed.has(id))
      if (failed.length === prev.failed.length && !prev.waiting.length) return prev
      const reasons = Object.fromEntries(
        Object.entries(prev.reasons).filter(([id]) => allowed.has(id))
      )
      return !prev.list.length && !failed.length
        ? undefined
        : {
            ...prev,
            failed,
            reasons,
            // Nobody knows what those still waited for would have found.
            asked: prev.waiting.length ? failed.length : prev.asked,
            waiting: [],
          }
    })
    void window.desktop
      .updateWorkspace({ action: 'searchSources', kind, value: next })
      .catch((error) =>
        setError(errorMessage(error instanceof Error ? error.message : String(error)))
      )
  }
  const search = async (term = source.trim()) => {
    if (!term) return
    const seq = ++searchSeqRef.current
    setError('')
    setSearching(true)
    setAsking(term)
    try {
      let sourcesToAsk = chosen
      if (
        savedByKind[kind] === undefined &&
        !touchedKindsRef.current.has(kind) &&
        workspaceLoadRef.current
      ) {
        const loaded = await workspaceLoadRef.current
        if (searchSeqRef.current !== seq) return
        if (loaded?.[kind] !== undefined) {
          sourcesToAsk = loaded[kind]!.filter((id) => !needsKey(id))
        }
      }
      if (!sourcesToAsk.length) return
      setFound({
        list: [],
        failed: [],
        reasons: {},
        asked: sourcesToAsk.length,
        waiting: sourcesToAsk,
      })
      // R-828: every source is asked on its own, so a slow one does not hold back the others. What comes later is
      // added at the end, and what is said about the others stands below: nothing moves under the pointer.
      await Promise.all(
        sourcesToAsk.map(async (id) => {
          const result = await window.explorer.request({
            action: 'metadataSearch',
            query: term,
            sources: [id],
          })
          if (searchSeqRef.current !== seq) return
          setFound(
            (prev) =>
              prev && {
                ...prev,
                list: [...prev.list, ...(result.candidates ?? [])],
                failed: [...prev.failed, ...(result.failedSources ?? [])],
                reasons: { ...prev.reasons, ...result.failedReasons },
                waiting: prev.waiting.filter((one) => one !== id),
              }
          )
        })
      )
    } catch (error) {
      if (searchSeqRef.current !== seq) return
      // The request itself was refused: the answers still to come are not waited for.
      searchSeqRef.current += 1
      setSearching(false)
      setFound((prev) => (prev?.list.length ? { ...prev, waiting: [] } : undefined))
      setError(errorMessage(error instanceof Error ? error.message : String(error)))
    } finally {
      if (searchSeqRef.current === seq) setSearching(false)
    }
  }
  // R-562: smart input detects URLs/App IDs automatically; everything else searches by name.
  const trimmed = source.trim()
  const detected = sourceForUrl(trimmed)
  const unknownUrl = /^https?:\/\//i.test(trimmed) && !detected
  // R-285: a site that needs the user's own key says so here, with a way to the settings, before anything is asked.
  const keyed = detected ? keySite(detected) : undefined
  const [keyStatus, setKeyStatus] = useState<Record<string, KeyStatus>>()
  useEffect(() => {
    if (!keyed) return
    let alive = true
    void window.explorer
      .request({ action: 'keyStatus' })
      .then((result) => alive && setKeyStatus(result.keys ?? {}))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [keyed?.id])
  // R-293, R-672: a store address (including DMM/FANZA games) is looked up through VNDB, and the badge says so.
  const viaVndb = detected === 'vndb' && !/^https:\/\/vndb\.org\//.test(source.trim())
  const detectedName = viaVndb
    ? tr('經 VNDB')
    : metadataSources.find((item) => item.id === detected)?.name
  const missingKey =
    !!keyed && keyed.need === 'required' && !!keyStatus && !keyStatus[keyed.id]?.set
  const openKeys = () =>
    window.dispatchEvent(
      new CustomEvent('morph:open-settings', { detail: { tab: 'keys', site: keyed?.id } })
    )
  // R-359: also called with the related work's address (the same game on VNDB) to preview that source instead.
  // R-449: `release` asks a MusicBrainz album for one of its versions (null: album data only); switching versions keeps
  // what was ticked (fields new to this version start ticked).
  const loadPreview = async (address = source.trim(), release?: string | null) => {
    setError('')
    importer.setResult('')
    const provider = address === source.trim() ? detected : sourceForUrl(address)
    if (!provider) {
      setError(tr('無法辨識這個網址的來源'))
      return
    }
    const before = release !== undefined ? preview : undefined
    setPreviewing(true)
    const result = await run({
      action: 'metadataPreview',
      source: address,
      provider,
      ...(release !== undefined ? { release } : {}),
      ...(row.contents?.audio ? { trackCount: row.contents.audio } : {}),
    }).finally(() => setPreviewing(false))
    if (result?.preview) {
      const next = result.preview
      const all = next.values.filter((v) => !noteKeys.includes(v.key)).map((v) => v.key)
      setPreview(next)
      if (before) {
        setKeys(
          all.filter(
            (key) => keys.includes(key) || !before.values.some((value) => value.key === key)
          )
        )
        return
      }
      importer.setReplace(false)
      setKeys(all)
      setImages([])
      setCover(ownCover ? 'keep' : 'version')
    }
  }
  // R-449: how a version reads in the menu: a matching track count first (it would be cut off at the end), then date ·
  // country · formats · tracks · label and catalogue number.
  const versionLabel = (version: MetadataVersion) =>
    [
      version.matches ? '✓ ' + tr('曲數相符') : undefined,
      version.date || '—',
      version.country,
      version.formats,
      version.tracks ? tr('{0} 首', version.tracks) : undefined,
      [version.label, version.catalog].filter(Boolean).join(' '),
      version.official ? undefined : tr('非正式'),
    ]
      .filter(Boolean)
      .join(' · ')
  const coverPicked = preview ? coverChoice(preview, cover) : 'keep'
  const importableValues = preview ? preview.values.filter((v) => !noteKeys.includes(v.key)) : []
  const allSelected = importableValues.length > 0 && keys.length === importableValues.length
  return (
    <Stack gap="xs" className="folder-source">
      <div className="source-import-bar">
        <div className="source-import-bar-left">
          <Button
            size="xs"
            variant={shown ? 'light' : 'default'}
            leftSection={<Icon name="search" size={14} />}
            rightSection={<FoldArrow open={shown} />}
            aria-expanded={shown}
            onClick={() => setExpanded((value) => !value)}
          >
            {tr('從網站匯入…')}
          </Button>
          {!shown && (
            <span className="source-import-summary" title={chosen.map(sourceName).join('、')}>
              {chosenLabel}
            </span>
          )}
        </div>
        {rightSlot && <div className="source-import-bar-right">{rightSlot}</div>}
      </div>
      <Fold open={shown}>
        <Stack gap="xs">
          <section className="ui-card source-import-panel">
            <div className="ui-card-body">
              <Stack gap="xs">
                <form
                  className="source-search"
                  onSubmit={(event) => {
                    event.preventDefault()
                    if (disabled || fieldDirty || busy || !trimmed || unknownUrl) return
                    if (detected) {
                      if (!missingKey) void loadPreview(trimmed)
                    } else if (chosen.length && !(searching && asking === trimmed)) {
                      void search(trimmed)
                    }
                  }}
                >
                  <TextInput
                    id="folder-source-search"
                    size="xs"
                    disabled={busy}
                    maxLength={500}
                    aria-label={tr('搜尋名稱或貼上網址')}
                    placeholder={tr('輸入作品名稱、網址或 Steam App ID')}
                    error={unknownUrl ? tr('無法辨識這個網址的來源') : undefined}
                    rightSection={
                      source ? (
                        <button
                          type="button"
                          className="source-search-clear"
                          aria-label={tr('清除輸入')}
                          disabled={busy}
                          onClick={() => {
                            searchSeqRef.current += 1
                            setSearching(false)
                            setSource('')
                            setPreview(undefined)
                            setFound(undefined)
                            setError('')
                          }}
                        >
                          <Icon name="close" size={12} />
                        </button>
                      ) : undefined
                    }
                    value={source}
                    onChange={(event) => {
                      setSource(event.currentTarget.value)
                      if (preview) setPreview(undefined)
                    }}
                    className="source-search-input"
                  />
                  <div className="source-search-bar">
                    <div className="source-search-bar-left">
                      {detectedName && (
                        <Badge
                          size="sm"
                          color="teal"
                          variant="light"
                          className="source-detected-pill"
                          leftSection={<Icon name="check" size={11} />}
                        >
                          {detectedName}
                        </Badge>
                      )}
                      <Popover position="bottom-start" withArrow shadow="md" width={350}>
                        <Popover.Target>
                          <Button
                            size="xs"
                            variant="default"
                            className="source-search-sources"
                            color={chosen.length ? undefined : 'red'}
                            disabled={busy}
                            rightSection={<Icon name="chevron-down" size={12} />}
                            aria-label={tr(
                              '搜尋的來源：{0}',
                              chosen.map(sourceName).join('、') || tr('未選來源')
                            )}
                            data-empty={chosen.length ? undefined : ''}
                            title={chosen.map(sourceName).join('、') || tr('未選來源')}
                          >
                            <span className="source-search-sources-text">{chosenLabel}</span>
                          </Button>
                        </Popover.Target>
                        <Popover.Dropdown className="source-search-menu">
                          {sourceGroups.map((group) => (
                            <div key={group.label} className="source-search-group">
                              <Text size="xs" fw={600}>
                                {group.label}
                              </Text>
                              <Group gap="xs" mt={4} mb={8}>
                                {group.ids.map((id) => (
                                  <Checkbox
                                    key={id}
                                    size="xs"
                                    label={
                                      needsKey(id)
                                        ? tr('{0}（需要金鑰）', sourceName(id))
                                        : sourceName(id)
                                    }
                                    checked={chosen.includes(id)}
                                    disabled={needsKey(id)}
                                    onChange={(event) => tick(id, event.currentTarget.checked)}
                                  />
                                ))}
                              </Group>
                            </div>
                          ))}
                          <Group gap="xs" mb={8}>
                            {keyless.length > 0 && (
                              <Button
                                size="compact-xs"
                                variant="subtle"
                                onClick={() =>
                                  window.dispatchEvent(
                                    new CustomEvent('morph:open-settings', {
                                      detail: { tab: 'keys', site: keyless[0] },
                                    })
                                  )
                                }
                              >
                                {tr('設定金鑰')}
                              </Button>
                            )}
                            <Button
                              size="compact-xs"
                              variant="subtle"
                              onClick={() => chooseSources(defaultSearchSources(kind))}
                            >
                              {tr('還原此類型預設')}
                            </Button>
                          </Group>
                          <div className="source-supported-footer">
                            <Text size="xs" fw={600} c="dimmed" mb={4}>
                              {tr('支援的網站')}
                            </Text>
                            <dl className="source-site-list">
                              {[...new Set(metadataSources.map((item) => item.group))].map(
                                (group) => (
                                  <div key={group}>
                                    <dt>{tr(group)}</dt>
                                    <dd>
                                      {metadataSources
                                        .filter((item) => item.group === group)
                                        .map((item) => item.name)
                                        .join('、')}
                                    </dd>
                                  </div>
                                )
                              )}
                              <div>
                                <dt>{tr('經 VNDB')}</dt>
                                <dd>
                                  Getchu、{tr('批評空間')}、Melonbooks、{tr('虎之穴')}、FANZA
                                </dd>
                              </div>
                            </dl>
                          </div>
                        </Popover.Dropdown>
                      </Popover>
                    </div>
                    <Button
                      type="submit"
                      size="xs"
                      loading={lookupSpinning}
                      disabled={
                        ((disabled || busy) && !previewing) ||
                        fieldDirty ||
                        !trimmed ||
                        unknownUrl ||
                        (detected ? missingKey : !chosen.length)
                      }
                    >
                      {detected || unknownUrl ? tr('取得預覽') : tr('搜尋')}
                    </Button>
                  </div>
                </form>
                {found &&
                  (!!found.list.length ||
                    !!found.failed.length ||
                    waitingLong ||
                    !found.waiting.length) && (
                    <div className="source-candidates">
                      <ul>
                        {found.list.map((item) => (
                          <li key={item.url}>
                            <button
                              type="button"
                              disabled={disabled || fieldDirty || busy}
                              onClick={() => {
                                setSource(item.url)
                                void loadPreview(item.url)
                              }}
                            >
                              <span className="candidate-title" title={item.title}>
                                {item.title}
                              </span>
                              <span className="candidate-meta">
                                <span className="candidate-detail" title={item.detail ?? ''}>
                                  {item.detail ?? ''}
                                </span>
                                <span className="candidate-badges">
                                  {item.adult && (
                                    <Badge variant="light" size="xs" color="red">
                                      {tr('成人')}
                                    </Badge>
                                  )}
                                  <Badge variant="light" size="xs">
                                    {sourceName(item.provider)}
                                  </Badge>
                                </span>
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                      {found.failed.length > 0 && (
                        <div className="source-candidates-failed" role="status">
                          <Text size="xs" c="orange" className="source-candidates-failed-text">
                            {(() => {
                              const names = found.failed.map(sourceName).join('、')
                              const kinds = [
                                ...new Set(
                                  found.failed.map((id) => found.reasons[id]).filter(Boolean)
                                ),
                              ]
                              const reason =
                                kinds.length === 1
                                  ? ({
                                      busy: tr('來源暫時忙碌'),
                                      slow: tr('回應逾時'),
                                      offline: tr('無法連線'),
                                      restricted: tr('需要權限或金鑰'),
                                      format: tr('回應格式變更'),
                                    }[kinds[0]] ?? '')
                                  : ''
                              return reason
                                ? tr('{0} 搜尋失敗（{1}）', names, reason)
                                : tr('{0} 搜尋失敗', names)
                            })()}
                          </Text>
                          <Button
                            size="compact-xs"
                            variant="light"
                            color="orange"
                            className="source-candidates-retry"
                            leftSection={<Icon name="refresh" size={12} />}
                            disabled={
                              disabled ||
                              fieldDirty ||
                              busy ||
                              searching ||
                              !trimmed ||
                              !chosen.length ||
                              !!detected ||
                              unknownUrl
                            }
                            onClick={() => void search(trimmed)}
                          >
                            {tr('再試一次')}
                          </Button>
                        </div>
                      )}
                      {waitingLong && (
                        <Text size="xs" c="dimmed" role="status">
                          {tr('還在等 {0} 回應…', found.waiting.map(sourceName).join('、'))}
                          {found.waiting.includes('musicbrainz') &&
                            ' ' + tr('MusicBrainz 連線較慢，最久約 45 秒。')}
                        </Text>
                      )}
                      {!found.list.length &&
                        !found.waiting.length &&
                        found.failed.length < found.asked && (
                          <Text size="xs" c="dimmed">
                            {tr('沒有找到結果，可以改個名稱再搜尋，或直接貼上網址。')}
                          </Text>
                        )}
                    </div>
                  )}
              </Stack>
            </div>
          </section>

          <FoldIn>
            {keyed &&
              (missingKey ||
                (keyed.need === 'optional' && keyStatus && !keyStatus[keyed.id]?.set)) && (
                <Banner
                  kind={missingKey ? 'warning' : undefined}
                  action={
                    <Button size="compact-xs" variant="light" onClick={openKeys}>
                      {tr('前往設定')}
                    </Button>
                  }
                >
                  {missingKey
                    ? tr('{0} 需要你自己的金鑰才能查資料。', keyed.name)
                    : tr('{0} 可以加上你的金鑰：{1}', keyed.name, tr(keyed.purpose))}
                </Banner>
              )}
          </FoldIn>
          <FoldIn>{importer.result && <Banner kind="safe">{importer.result}</Banner>}</FoldIn>
          {preview && (
            <section className="ui-card source-preview">
              <div className="ui-card-body">
                <div className="source-preview-title">
                  <Text fw={600} size="sm">
                    {preview.title}
                  </Text>
                  <Text size="xs" c="dimmed" className="path">
                    {preview.source}
                  </Text>
                </div>
                {preview.versions && (
                  <Stack gap={4} mt="xs">
                    <Select
                      size="xs"
                      label={tr('版本')}
                      allowDeselect={false}
                      disabled={disabled || busy}
                      value={preview.version ?? ''}
                      data={[
                        ...preview.versions.map((version) => ({
                          value: version.id,
                          label: versionLabel(version),
                        })),
                        { value: '', label: tr('不選版本，只用專輯資料') },
                      ]}
                      onChange={(value) =>
                        value !== null &&
                        value !== (preview.version ?? '') &&
                        void loadPreview(
                          String(
                            preview.values.find((v) => v.key === 'RELEASE_GROUP_URL')?.value ??
                              preview.source
                          ),
                          value || null
                        )
                      }
                    />
                    {preview.versionPick === 'fallback' && !!row.contents?.audio && (
                      <Text size="xs" c="orange">
                        {tr(
                          '沒有曲數與資料夾（{0} 首）相符的版本，先選了最早的正式版。',
                          row.contents.audio
                        )}
                      </Text>
                    )}
                  </Stack>
                )}
                {(preview.image || preview.albumImage) && (
                  <CoverChoices
                    preview={preview}
                    value={coverPicked}
                    disabled={disabled || busy}
                    onChange={setCover}
                  />
                )}
                {preview.related && (
                  <Banner
                    kind="info"
                    mt="xs"
                    action={
                      <Button
                        size="compact-xs"
                        variant="light"
                        disabled={disabled}
                        onClick={() => {
                          const url = preview.related!.url
                          setSource(url)
                          void loadPreview(url)
                        }}
                      >
                        {tr('改看 VNDB 的資料')}
                      </Button>
                    }
                  >
                    {tr('VNDB 也有這部作品：{0}', preview.related.title || preview.related.url)}
                  </Banner>
                )}
                {importableValues.length > 0 && (
                  <div className="source-preview-fields">
                    <div className="source-preview-fields-header">
                      <Text size="xs" fw={600} c="dimmed">
                        {tr('可匯入欄位 ({0}/{1})', keys.length, importableValues.length)}
                      </Text>
                      <Button
                        size="compact-xs"
                        variant="subtle"
                        onClick={() =>
                          setKeys(allSelected ? [] : importableValues.map((item) => item.key))
                        }
                      >
                        {allSelected ? tr('取消全選') : tr('全選')}
                      </Button>
                    </div>
                    <div className="source-preview-list">
                      {importableValues.map((v) => {
                        const next = Array.isArray(v.value) ? v.value.join('、') : String(v.value)
                        const provider = preview.provider ?? 'eh'
                        const saved = (prefix: string) =>
                          row.record?.attributes.find(
                            (attribute) =>
                              attribute.attributeId === prefix + '-' + v.key.toLowerCase()
                          )
                        // Old ExHentai data is under exh-…; the import looks there too.
                        const existing =
                          saved(provider) ?? (provider === 'eh' ? saved('exh') : undefined)
                        const current = existing
                          ? Array.isArray(existing.value)
                            ? existing.value.join('、')
                            : String(existing.value)
                          : ''
                        const same = !!existing && current === next
                        const label = fieldLabel(v.key)
                        return (
                          <div
                            key={v.key}
                            className={'source-preview-item' + (same ? ' is-same' : '')}
                          >
                            <Checkbox
                              size="xs"
                              aria-label={label}
                              checked={keys.includes(v.key)}
                              onChange={(e) =>
                                setKeys((list) =>
                                  e.currentTarget.checked
                                    ? [...list, v.key]
                                    : list.filter((k) => k !== v.key)
                                )
                              }
                            />
                            <div className="source-preview-item-body">
                              <div className="source-preview-item-top">
                                <span className="source-preview-label">{label}</span>
                                {same && (
                                  <Badge size="xs" variant="light" color="gray">
                                    {tr('相同')}
                                  </Badge>
                                )}
                                {/* R-731: such a field is never overwritten, so it is marked before importing. */}
                                {!same && existing?.source === 'manual' && (
                                  <Badge size="xs" variant="light" color="gray">
                                    {tr('已手動修改')}
                                  </Badge>
                                )}
                              </div>
                              {!same && (
                                <div className="source-preview-value">
                                  <LongValue text={next} />
                                </div>
                              )}
                              {current && !same && (
                                <div className="source-preview-old">{tr('原：{0}', current)}</div>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )}
                {preview.values.find((v) => v.key === 'COVER_STATUS') && (
                  <Banner kind="warning" mt="xs">
                    {String(preview.values.find((v) => v.key === 'COVER_STATUS')!.value)}
                  </Banner>
                )}
                {languageNotice(preview.values.find((v) => v.key === 'LANGUAGE_NOTICE')?.value) && (
                  <Banner kind="warning" mt="xs">
                    {languageNotice(preview.values.find((v) => v.key === 'LANGUAGE_NOTICE')!.value)}
                  </Banner>
                )}
                {!!preview.images?.length && (
                  <Details
                    className="source-images-fold"
                    summary={
                      <>
                        <span>{tr('更多圖片 ({0})', preview.images.length)}</span>
                        {images.length > 0 && (
                          <Badge size="xs" variant="light" color="blue">
                            {tr('已選 {0}', images.length)}
                          </Badge>
                        )}
                      </>
                    }
                  >
                    <div className="source-images-grid">
                      {preview.images.map((image, index) => {
                        const picked = images.includes(index)
                        const label = imageLabel(image)
                        return (
                          <button
                            key={index}
                            type="button"
                            className={'source-image-tile' + (picked ? ' picked' : '')}
                            aria-pressed={picked}
                            aria-label={label}
                            onClick={() =>
                              setImages((list) =>
                                picked ? list.filter((i) => i !== index) : [...list, index]
                              )
                            }
                          >
                            <img src={image.image} alt="" />
                            {picked && (
                              <span className="source-image-check" aria-hidden="true">
                                <Icon name="check" size={11} />
                              </span>
                            )}
                            <span className="source-image-caption">{label}</span>
                          </button>
                        )
                      })}
                    </div>
                  </Details>
                )}
                <Text size="xs" c="dimmed" mt="xs">
                  {tr('日期依網站標示；你手動改過的欄位不會被覆蓋。')}
                  {preview.provider === 'tmdb' &&
                    ' ' + tr('本產品使用 TMDB API，但未經 TMDB 認可或認證。')}
                </Text>
                <div className="settings-savebar source-preview-bar">
                  <Checkbox
                    size="xs"
                    label={tr('更新已從網站匯入的欄位')}
                    checked={importer.replace}
                    onChange={(event) => importer.setReplace(event.currentTarget.checked)}
                  />
                  <Group gap="xs" wrap="nowrap">
                    <Button
                      size="xs"
                      variant="default"
                      disabled={busy}
                      onClick={() => setPreview(undefined)}
                    >
                      {tr('取消預覽')}
                    </Button>
                    <Button
                      size="xs"
                      loading={applySpinning}
                      disabled={
                        (disabled && !applying) ||
                        fieldDirty ||
                        (!keys.length && coverPicked === 'keep' && !images.length)
                      }
                      onClick={async () => {
                        if (applying) return
                        setApplying(true)
                        try {
                          if (
                            await run({
                              action: 'metadataApply',
                              rowId: row.rowId,
                              revision: row.record!.revision,
                              token: preview.token,
                              keys,
                              image: coverPicked === 'image',
                              ...(coverPicked === 'album' ? { albumImage: true } : {}),
                              mode: importer.replace ? 'replace' : 'fill',
                              ...(images.length ? { images } : {}),
                            })
                          ) {
                            importer.setResult(tr('已匯入選定資料，可至「資料」查看。'))
                            setPreview(undefined)
                          }
                        } finally {
                          setApplying(false)
                        }
                      }}
                    >
                      {tr('匯入選定資料')}
                    </Button>
                  </Group>
                </div>
              </div>
            </section>
          )}
        </Stack>
      </Fold>
    </Stack>
  )
}

// R-830: one question instead of a checkbox for each picture: click the one that becomes the folder's cover.
function CoverChoices({
  preview,
  value,
  disabled,
  onChange,
}: {
  preview: MetadataPreview
  value: CoverChoice
  disabled: boolean
  onChange: (wish: CoverWish) => void
}) {
  const group = useId()
  const version = preview.versions?.find((one) => one.id === preview.version)
  const choices: {
    value: CoverChoice
    wish: CoverWish
    image?: string
    label: string
    detail?: string
  }[] = []
  if (preview.image) {
    choices.push({
      value: 'image',
      wish: preview.versions && !version ? 'album' : 'version',
      image: preview.image,
      ...(version
        ? {
            label: tr('這個版本'),
            detail: [version.date?.slice(0, 4), version.country].filter(Boolean).join(' · '),
          }
        : preview.versions
          ? { label: tr('專輯通用'), detail: tr('不分版本') }
          : { label: tr('網站的封面') }),
    })
  }
  if (preview.albumImage) {
    choices.push({
      value: 'album',
      wish: 'album',
      image: preview.albumImage,
      label: tr('專輯通用'),
      detail: tr('不分版本'),
    })
  }
  choices.push({ value: 'keep', wish: 'keep', label: tr('不存封面'), detail: tr('維持現狀') })
  return (
    <fieldset className="source-covers" disabled={disabled}>
      <legend>{tr('資料夾封面')}</legend>
      <div className="source-images-grid">
        {choices.map((choice) => {
          const picked = value === choice.value
          return (
            <label key={choice.value} className={'source-image-tile' + (picked ? ' picked' : '')}>
              <input
                type="radio"
                name={group}
                checked={picked}
                onChange={() => onChange(choice.wish)}
              />
              {choice.image ? (
                <img src={choice.image} alt="" />
              ) : (
                <span className="source-cover-none">
                  <Icon name="eye-off" size={20} />
                </span>
              )}
              {picked && (
                <span className="source-image-check" aria-hidden="true">
                  <Icon name="check" size={11} />
                </span>
              )}
              <span className="source-image-caption">
                {choice.label}
                {choice.detail && <small>{choice.detail}</small>}
              </span>
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}

// R-332: a long value (a synopsis) shows a few lines and opens on a click.
function LongValue({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  if (text.length <= 160) return <>{text}</>
  return (
    <div className={'source-long' + (open ? ' open' : '')}>
      <span>{text}</span>
      <Button variant="subtle" size="compact-xs" onClick={() => setOpen(!open)}>
        {open ? tr('收合') : tr('展開全文')}
      </Button>
    </div>
  )
}
