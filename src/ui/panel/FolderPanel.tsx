import {
  Badge,
  Button,
  Group,
  Menu,
  SegmentedControl,
  Select,
  Stack,
  Tabs,
  Text,
  Tooltip,
} from '@mantine/core'
import { useEffect, useLayoutEffect, useMemo, useState } from 'react'

import { groupValue, isFilled } from '../../shared/cells'
import {
  builtinPanel,
  type ExplorerRequest,
  type ExplorerResponse,
  gameActionTemplates,
  launchGap,
} from '../../shared/explorer'
import { groupOfField, setGroupSource } from '../../shared/fieldGroups'
import { dateOrText } from '../../shared/fields'
import {
  detectFolderKind,
  effectiveKind,
  folderKinds,
  type KindSample,
  sampleOf,
} from '../../shared/kind'
import {
  addCommonFields,
  cardChoice,
  cardPresets,
  panelCells,
  panelChoice,
  presetDraft,
  rowCells,
  syncPresetDraft,
} from '../../shared/layouts'
import {
  type Attribute,
  fieldValue,
  type FolderRow,
  type Project,
  type Request,
  type Response,
} from '../../shared/model'
import { metadataSources } from '../../shared/sources'

import { useIsWork, useParentKind } from '../browse/folderKind'
import { HelpLabel } from '../common/HelpTip'
import { Icon } from '../common/icons'
import { usePendingAction } from '../common/loadingFeedback'
import { isShortcut } from '../common/shortcuts'
import { TipIconButton } from '../common/TipIconButton'
import { commonFieldNames } from '../editor/commonFields'
import { fieldSource, fieldSourceGroups, rowFieldAttributes } from '../editor/fieldSources'
import { importedFieldLabels } from '../editor/importedFieldLabels'
import { layoutName as presetName } from '../editor/layoutName'
import { GameActionTargets } from '../game/GameActions'
import { GameExtraSettings } from '../game/GameExtras'
import { t as tr, useLocale } from '../i18n'
import { FolderSourceImport, useSourceImport } from '../metadata/FolderSourceImport'
import { FolderAdvanced, FolderBoundary } from './FolderAdvanced'
import { FolderFieldInput } from './FolderFieldInput'
import { FolderImages } from './FolderImages'

type Act = (request: Request) => Promise<Response | undefined>
type Run = (request: ExplorerRequest) => Promise<ExplorerResponse | undefined>

// The tab you were on stays when you move to another folder.
let lastTab: string | null = null

export function FolderPanel({
  row,
  shared,
  project,
  busy,
  act,
  run,
  onDirty,
  onEditLayout,
  onLayoutConfig,
  initialTab = 'fields',
}: {
  row: FolderRow
  // Another linked project also shows this folder.
  shared?: boolean
  project: Project
  busy: boolean
  act: Act
  run: Run
  onDirty: (dirty: boolean) => void
  onEditLayout?: () => void
  // R-409: opens the layout window at this folder, on cards or the right panel.
  onLayoutConfig?: (target: 'card' | 'panel') => void
  initialTab?: string
}) {
  useLocale()

  const [error, setError] = useState('')
  const { pending, spinning, runPending } = usePendingAction()
  const [privateValues, setPrivate] = useState(false)
  const [values, setValues] = useState<Record<string, unknown>>({})
  const [newOptions, setNewOptions] = useState<Record<string, string>>({})
  const [editedFields, setEditedFields] = useState<string[]>([])
  useEffect(() => setEditedFields([]), [row.rowId, privateValues])
  const [tab, setTab] = useState<string | null>(
    initialTab === 'source'
      ? 'fields'
      : initialTab === 'fields'
        ? (lastTab ?? 'fields')
        : initialTab
  )
  const [targetDirty, setTargetDirty] = useState(false)
  useEffect(() => {
    setTab(
      initialTab === 'source' || (initialTab === 'game' && effectiveKind(row) !== 'game')
        ? 'fields'
        : initialTab
    )
  }, [row.rowId, initialTab])
  const importer = useSourceImport()
  useEffect(() => {
    if (tab) lastTab = tab
  }, [tab])
  // A short look at the folder's files tells what it probably is; it is listed once per folder.
  const [sample, setSample] = useState<KindSample>()
  useEffect(() => {
    let alive = true
    setSample(undefined)
    void window.explorer
      .request({ action: 'content', rowId: row.rowId, limit: 60 })
      .then((result) => {
        // R-494: the whole folder's count when the main process gives it, not only these first files.
        if (alive && result.content) {
          setSample(result.content.sample ?? sampleOf(result.content.entries))
        }
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [row.rowId])
  const parentKind = useParentKind(row)
  const isWork = useIsWork(row)
  const kindSample = sample ?? row.contents
  const detectedKind = detectFolderKind(row, kindSample, parentKind)
  const folderKind = detectedKind.kind
  const isGame = folderKind === 'game'
  const kindLabel: Record<string, string> = {
    game: tr('遊戲'),
    book: tr('書籍／漫畫'),
    music: tr('音樂'),
    video: tr('影片'),
    general: tr('一般'),
  }
  // R-409: the layouts this folder shows and where they come from; they are set in the layout window.
  const sourceLabel: Record<string, string> = {
    folder: tr('專屬'),
    type: tr('類型'),
    level: tr('層級'),
    default: tr('預設'),
  }
  const shownCard = (() => {
    const { id, source } = cardChoice(project, row, isWork)
    const preset = cardPresets(project).find((p) => p.id === id) ?? cardPresets(project)[0]
    return { name: presetName(preset), source: sourceLabel[source] }
  })()
  const shownPanel = (() => {
    const choice = panelChoice(project, row, folderKind)
    const preset = choice && project.panelPresets?.find((p) => p.id === choice.id)
    return preset
      ? { name: presetName(preset), source: sourceLabel[choice!.source] }
      : { name: tr('內建詳情'), source: sourceLabel.default }
  })()
  const fields = useMemo(
    () =>
      [
        ...new Map(
          [
            ...project.fieldBindings.map((f) => ({
              attributeId: f.attributeId,
              key: f.alias,
              type: f.type,
            })),
            ...(row.record?.attributes ?? []),
            ...(row.record?.projectOverrides[row.projectId] ?? []),
          ].map((a) => [a.attributeId, a])
        ).values(),
      ].map((a) => {
        // A field switched between text and date is edited, and saved, with its current type (R-240).
        const type = project.fieldBindings.find((f) => f.attributeId === a.attributeId)?.type
        return type && type !== a.type && dateOrText(a.type, type) ? { ...a, type } : a
      }),
    [project.fieldBindings, row.record]
  )
  const configured = new Set(project.fieldBindings.map((f) => f.attributeId))
  // Fields in a group are shown together under the group (R-226), not in their source.
  const mainFields = fields.filter(
    (f) => configured.has(f.attributeId) && !groupOfField(project, f.attributeId)
  )
  // R-509: each image component with where it is shown (card or details); one shown in both is listed once.
  const imageCells = [
    ...rowCells(project, row, isWork).map((cell) => ({ cell, where: 'card' as const })),
    ...panelCells(project, row, folderKind, (k) => builtinPanel(project, k)).map((cell) => ({
      cell,
      where: 'panel' as const,
    })),
  ].filter(
    (item, index, all) =>
      item.cell.kind === 'image' &&
      all.findIndex((other) => other.cell.cellId === item.cell.cellId) === index
  )
  const assets = row.record?.assets ?? []
  const showImages = imageCells.length > 0 || assets.length > 0 || !!row.record
  useEffect(() => {
    if (
      (tab === 'images' && !showImages) ||
      (tab === 'game' && !isGame) ||
      (tab === 'appearance' && !row.record)
    ) {
      setTab('fields')
    }
  }, [tab, showImages, isGame, row.record])
  const original = useMemo(
    () =>
      Object.fromEntries(
        fields.map((f) => {
          const own = privateValues
            ? row.record?.projectOverrides[row.projectId]?.find(
                (a) => a.attributeId === f.attributeId
              )
            : undefined
          return [
            f.attributeId,
            own
              ? own.value
              : row.record?.attributes.find((a) => a.attributeId === f.attributeId)?.value,
          ]
        })
      ),
    [fields, row.record, privateValues]
  )
  const changedCount = fields.filter(
    (f) =>
      Object.hasOwn(values, f.attributeId) &&
      JSON.stringify(values[f.attributeId]) !== JSON.stringify(original[f.attributeId])
  ).length
  const fieldDirty = changedCount > 0
  useLayoutEffect(() => {
    onDirty(fieldDirty || targetDirty)
    return () => onDirty(false)
  }, [fieldDirty, targetDirty, onDirty])
  useEffect(() => {
    if (!fieldDirty) setValues({})
  }, [row.record?.revision])
  const disabled = busy || row.readonly || row.stopped || !!row.error || !row.record
  const edit = (id: string, value: unknown) => {
    setEditedFields((ids) => (ids.includes(id) ? ids : [...ids, id]))
    setValues((v) => ({ ...v, [id]: value }))
  }
  const effective = (id: string) => (Object.hasOwn(values, id) ? values[id] : original[id])
  const attributes = rowFieldAttributes([row])
  const visibleField = (f: { attributeId: string }) =>
    isFilled(effective(f.attributeId)) || editedFields.includes(f.attributeId)
  const save = async () => {
    const changed: Attribute[] = fields
      .filter(
        (f) =>
          Object.hasOwn(values, f.attributeId) &&
          JSON.stringify(values[f.attributeId]) !== JSON.stringify(original[f.attributeId])
      )
      .map((f) => ({ ...f, value: values[f.attributeId], source: 'manual' }))
    if (
      await run({
        action: 'attributes',
        rowId: row.rowId,
        revision: row.record!.revision,
        values: changed,
        private: privateValues,
      })
    ) {
      setValues({})
    }
  }
  // A new option joins the project's choice field (shared by every folder), then fills this folder's value.
  const addOption = async (attributeId: string, option: string) => {
    if (!option) return
    const binding = project.fieldBindings.find((field) => field.attributeId === attributeId)
    if (!binding) return
    if (!binding.options?.includes(option)) {
      const saved = await act({
        action: 'saveProject',
        project: {
          ...project,
          fieldBindings: project.fieldBindings.map((field) =>
            field.attributeId === attributeId
              ? { ...field, options: [...(field.options ?? []), option] }
              : field
          ),
        },
      })
      if (!saved) return
    }
    edit(attributeId, option)
    setNewOptions((v) => ({ ...v, [attributeId]: '' }))
  }
  const importedLabels = importedFieldLabels()
  const fieldLabel = (attributeId: string) => {
    const key = fields.find((field) => field.attributeId === attributeId)?.key ?? attributeId
    return (
      project.fieldBindings.find((binding) => binding.attributeId === attributeId)?.alias ??
      importedLabels[key] ??
      key
    )
  }
  const restoreField = async (attributeId: string) => {
    const sharedAttr = row.record?.attributes.find((a) => a.attributeId === attributeId)
    const hasSavedOriginal =
      !privateValues &&
      sharedAttr?.source === 'manual' &&
      !!sharedAttr.sourceRecord &&
      Object.hasOwn(sharedAttr.sourceRecord, 'originalValue')
    if (hasSavedOriginal && row.record) {
      const response = await run({
        action: 'restoreAttribute',
        rowId: row.rowId,
        revision: row.record.revision,
        attributeId,
      })
      if (!response) return
    }
    setValues((prev) => {
      if (!Object.hasOwn(prev, attributeId)) return prev
      const next = { ...prev }
      delete next[attributeId]
      return next
    })
    setEditedFields((ids) => ids.filter((id) => id !== attributeId))
  }
  // Where an imported value came from, shown under its label until the value is edited.
  const fieldNote = (attributeId: string, hideOriginNote = false) => {
    const origin = fieldSource(attributeId, attributes)
    const attribute =
      (privateValues
        ? row.record?.projectOverrides[row.projectId]?.find((a) => a.attributeId === attributeId)
        : undefined) ?? row.record?.attributes.find((a) => a.attributeId === attributeId)
    const draftChanged =
      Object.hasOwn(values, attributeId) &&
      JSON.stringify(values[attributeId]) !== JSON.stringify(original[attributeId])
    if (draftChanged || attribute?.source === 'manual') {
      if (origin === tr('自建')) return undefined
      return hideOriginNote ? tr('已手動修改') : `${origin} · ${tr('已手動修改')}`
    }
    if (hideOriginNote) return undefined
    if (!attribute) return origin === tr('自建') ? undefined : origin
    const provider = attribute.sourceRecord?.provider
    const name = metadataSources.find((item) => item.id === provider)?.name
    return name ? tr('來自 {0}', name) : tr('來自網站匯入')
  }
  const renderField = (f: (typeof fields)[number], options?: { hideOriginNote?: boolean }) => {
    const sharedAttr = row.record?.attributes.find((a) => a.attributeId === f.attributeId)
    const hasSavedOriginal =
      !privateValues &&
      sharedAttr?.source === 'manual' &&
      !!sharedAttr.sourceRecord &&
      Object.hasOwn(sharedAttr.sourceRecord, 'originalValue')
    const hasDraftImportedChange =
      !privateValues &&
      Object.hasOwn(values, f.attributeId) &&
      sharedAttr?.source !== 'manual' &&
      !!sharedAttr?.sourceRecord &&
      JSON.stringify(values[f.attributeId]) !== JSON.stringify(original[f.attributeId])
    const label = fieldLabel(f.attributeId)
    return (
      <div key={f.attributeId} className="field-with-action">
        <FolderFieldInput
          field={{ ...f, key: label }}
          value={effective(f.attributeId)}
          binding={project.fieldBindings.find((binding) => binding.attributeId === f.attributeId)}
          note={fieldNote(f.attributeId, options?.hideOriginNote)}
          disabled={disabled}
          busy={busy}
          draftOption={newOptions[f.attributeId] ?? ''}
          onDraftOption={(text) => setNewOptions((v) => ({ ...v, [f.attributeId]: text }))}
          onChange={(value) => edit(f.attributeId, value)}
          onAddOption={(option) => void addOption(f.attributeId, option)}
        />
        {(hasSavedOriginal || hasDraftImportedChange) && (
          <div className="field-restore-row">
            <Button
              size="compact-xs"
              variant="subtle"
              disabled={disabled || (hasSavedOriginal && fieldDirty)}
              aria-label={tr('恢復來源值 {0}', label)}
              onClick={() => void restoreField(f.attributeId)}
            >
              {tr('恢復來源值')}
            </Button>
          </div>
        )}
      </div>
    )
  }
  // Field sections (sources and groups) start folded so the Data tab stays short; the titles show how many hold data.
  // A list with a single section shows it open. What the user opens stays open until another folder is shown (R-231).
  const [openSections, setOpenSections] = useState<string[]>([])
  useEffect(() => setOpenSections([]), [row.rowId])
  const section = (key: string, alone: boolean) => ({
    open: alone || openSections.includes(key),
    onClick: (event: React.MouseEvent) => {
      if (alone) return
      event.preventDefault()
      setOpenSections((now) =>
        now.includes(key) ? now.filter((item) => item !== key) : [...now, key]
      )
    },
  })
  const mainSections =
    (project.fieldGroups?.length ?? 0) +
    fieldSourceGroups(mainFields.filter(visibleField), attributes).length
  // A field group: every member's value side by side, and which member this folder shows (saved in the project).
  const folderId = row.record?.folderId
  const renderFieldGroups = () =>
    (project.fieldGroups ?? []).map((group) => {
      const alias = (id: string) =>
        project.fieldBindings.find((field) => field.attributeId === id)?.alias ?? id
      const shown = groupValue(project, group, row)
      const chosen = folderId ? project.groupSources?.[folderId]?.[group.groupId] : undefined
      const members = group.memberIds.flatMap(
        (id) => fields.find((f) => f.attributeId === id) ?? []
      )
      const fold = section('group:' + group.groupId, mainSections <= 1)
      return (
        <details
          key={group.groupId}
          className="field-source-group field-group-block"
          open={fold.open}
        >
          <summary onClick={fold.onClick}>
            {group.name}{' '}
            <Text component="span" size="xs" c="dimmed">
              {shown.attributeId ? tr('顯示「{0}」', alias(shown.attributeId)) : tr('都沒有值')}
            </Text>
          </summary>
          <Stack gap="xs">
            <Select
              size="xs"
              label={tr('這個資料夾顯示')}
              disabled={busy || !folderId}
              allowDeselect={false}
              value={chosen ?? ''}
              data={[
                { value: '', label: tr('自動（依群組順序）') },
                ...group.memberIds.map((id) => ({
                  value: id,
                  label: alias(id),
                  disabled: id !== chosen && !isFilled(fieldValue(row, id)),
                })),
              ]}
              onChange={(value) =>
                folderId &&
                void act({
                  action: 'saveProject',
                  project: setGroupSource(project, folderId, group.groupId, value || undefined),
                })
              }
            />
            {shown.chosenEmpty && chosen && (
              <Text size="xs" c="orange" role="status">
                {shown.attributeId
                  ? tr(
                      '指定的「{0}」目前沒有值，暫時依順序顯示「{1}」。',
                      alias(chosen),
                      alias(shown.attributeId)
                    )
                  : tr('指定的「{0}」目前沒有值。', alias(chosen))}
              </Text>
            )}
            <Stack>{members.map((f) => renderField(f))}</Stack>
          </Stack>
        </details>
      )
    })
  // Which website a field came from (its id prefix, or the import record), and the folder's address there.
  const providerOf = (attributeId: string) =>
    metadataSources.find((source) => attributeId.startsWith(source.id + '-'))?.id ??
    row.record?.attributes.find((a) => a.attributeId === attributeId)?.sourceRecord?.provider
  const own = tr('自建')
  const ownFields = fields.filter((f) => fieldSource(f.attributeId, attributes) === own)
  const siteFields = fields.filter((f) => fieldSource(f.attributeId, attributes) !== own)
  const [activeSiteFields, setActiveSiteFields] = useState<string[]>([])
  useEffect(() => {
    setActiveSiteFields([])
  }, [row.rowId, privateValues])
  const displaySiteValue = (value: unknown) =>
    Array.isArray(value)
      ? value.join('、')
      : typeof value === 'boolean'
        ? value
          ? tr('是')
          : tr('否')
        : value == null || value === ''
          ? '—'
          : String(value)
  const refetch = (provider: string | undefined) => {
    const address =
      (provider &&
        row.record?.attributes.find((a) => a.attributeId === provider + '-source_url')?.value) ??
      row.record?.attributes.find((a) => providerOf(a.attributeId) === provider)?.sourceRecord?.url
    if (typeof address === 'string') importer.setSource(address)
    setImportSignal((n) => n + 1)
    requestAnimationFrame(() => {
      const input = document.getElementById('folder-source-search')
      input?.scrollIntoView({ block: 'center' })
      input?.focus()
    })
  }
  const removeSite = (provider: string | undefined, name: string) => {
    if (!provider || !row.record) return
    if (!window.confirm(tr('移除「{0}」匯入的資料？你手動修改過的欄位會保留。', name))) return
    void run({ action: 'removeSource', rowId: row.rowId, revision: row.record.revision, provider })
  }
  const renderSites = () =>
    fieldSourceGroups(
      siteFields.filter((f) => visibleField(f)),
      attributes
    ).map(({ source, fields: items }) => {
      const provider = providerOf(items[0].attributeId)
      const fold = section('site:' + source, false)
      return (
        <details key={source} className="site-source-card site-fields" open={fold.open}>
          <summary className="site-card-header" onClick={fold.onClick}>
            <span className="site-card-title">
              <Icon name={fold.open ? 'chevron-down' : 'chevron-right'} size={13} />
              <strong>{source}</strong>
              <span className="site-card-count">{tr('{0} 項', items.length)}</span>
            </span>
            <span className="site-card-actions">
              <TipIconButton
                label={tr('重新取得')}
                size="sm"
                variant="subtle"
                color="gray"
                aria-label={tr('重新取得 {0}', source)}
                disabled={disabled}
                onClick={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  refetch(provider)
                }}
              >
                <Icon name="refresh" size={14} />
              </TipIconButton>
              {provider && (
                <TipIconButton
                  label={tr('移除這個來源的資料')}
                  size="sm"
                  variant="subtle"
                  color="red"
                  disabled={disabled || fieldDirty}
                  onClick={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    removeSite(provider, source)
                  }}
                >
                  <Icon name="close" size={14} />
                </TipIconButton>
              )}
            </span>
          </summary>
          <div className="site-kv-list">
            {items.map((field) => {
              const id = field.attributeId
              const isOpen = activeSiteFields.includes(id) || Object.hasOwn(values, id)
              if (isOpen) return renderField(field, { hideOriginNote: true })
              const label = fieldLabel(id)
              const sharedAttr = row.record?.attributes.find((a) => a.attributeId === id)
              const isManual =
                (privateValues
                  ? row.record?.projectOverrides[row.projectId]?.find((a) => a.attributeId === id)
                  : sharedAttr
                )?.source === 'manual'
              const hasSavedOriginal =
                !privateValues &&
                sharedAttr?.source === 'manual' &&
                !!sharedAttr.sourceRecord &&
                Object.hasOwn(sharedAttr.sourceRecord, 'originalValue')
              return (
                <div key={id} className="site-kv-row">
                  <button
                    type="button"
                    className="site-kv-trigger"
                    disabled={disabled}
                    aria-label={tr('編輯 {0}', label)}
                    onClick={() =>
                      setActiveSiteFields((ids) => (ids.includes(id) ? ids : [...ids, id]))
                    }
                  >
                    <span className="site-kv-label">{label}</span>
                    <span className="site-kv-value">{displaySiteValue(effective(id))}</span>
                  </button>
                  {isManual && (
                    <span className="site-kv-meta">
                      <Badge size="xs" variant="light" color="blue">
                        {tr('已改')}
                      </Badge>
                      {hasSavedOriginal && (
                        <TipIconButton
                          label={tr('恢復來源值')}
                          size="xs"
                          variant="subtle"
                          color="gray"
                          disabled={disabled || fieldDirty}
                          aria-label={tr('恢復來源值 {0}', label)}
                          onClick={() => void restoreField(id)}
                        >
                          <Icon name="undo" size={12} />
                        </TipIconButton>
                      )}
                    </span>
                  )}
                </div>
              )
            })}
          </div>
        </details>
      )
    })
  // R-561: unfilled own fields live in the compact "+ 填入其他" menu on the Own Fields header (never mixed with site fields).
  const emptyOwnFields = ownFields.filter(
    (f) =>
      configured.has(f.attributeId) &&
      !groupOfField(project, f.attributeId) &&
      !isFilled(effective(f.attributeId)) &&
      !editedFields.includes(f.attributeId)
  )
  const boundary = (state: 'root' | 'not-game' | 'candidate', tool = false) => {
    if (!row.record || (fieldDirty && !window.confirm(tr('還有沒保存的修改，要放棄嗎？')))) return
    void run({
      action: 'boundary',
      rowId: row.rowId,
      revision: row.record.revision,
      state,
      tool,
    })
  }
  // Boundaries belong to games; other projects only see them when a game was actually detected in this folder.
  const gameDetected = !!row.boundary || !!row.record?.details?.boundary?.state
  // For a game the scan range sits in the game tab; Advanced keeps it for a detected game that is not one by type.
  const showBoundary = !isGame && gameDetected
  // What this folder still lacks, each with a button that goes straight to the place that fixes it.
  const empty = (value: unknown) =>
    value == null || value === '' || (Array.isArray(value) && value.length === 0)
  const todo: { key: string; text: string; button: string; go: () => void }[] = []
  if (row.record && !disabled) {
    const launchGapNow = isGame ? launchGap(project, row.record.details?.targets) : undefined
    if (launchGapNow) {
      todo.push({
        key: 'launch',
        text: launchGapNow === 'action' ? tr('尚未設定啟動操作') : tr('尚未指定啟動檔'),
        button: launchGapNow === 'action' ? tr('新增啟動操作') : tr('指定啟動檔'),
        go: () => setTab('game'),
      })
    }
    if (isGame && !row.record.details?.bannerAssetId && !assets.length) {
      todo.push({
        key: 'cover',
        text: tr('還沒有封面'),
        button: tr('選擇封面'),
        go: () => setTab('images'),
      })
    }
    if (
      configured.size &&
      fields.every((f) => !configured.has(f.attributeId) || empty(original[f.attributeId])) &&
      !row.record.attributes.some((a) => a.sourceRecord)
    ) {
      todo.push({
        key: 'data',
        text: tr('尚無作品資料'),
        button: tr('從網址取得資料'),
        go: () => {
          setTab('fields')
          setImportSignal((n) => n + 1)
          requestAnimationFrame(() => {
            const input = document.getElementById('folder-source-search')
            input?.scrollIntoView({ block: 'center' })
            input?.focus()
          })
        },
      })
    }
  }
  const [copiedPath, setCopiedPath] = useState(false)
  const [importSignal, setImportSignal] = useState(0)
  // R-540: brief "Applied" feedback next to instant-save controls (type, layout, cover).
  const [appliedMark, setAppliedMark] = useState<'kind' | 'layout' | 'cover' | ''>('')
  const flashApplied = (mark: 'kind' | 'layout' | 'cover') => setAppliedMark(mark)
  useEffect(() => {
    if (!appliedMark) return
    const timer = window.setTimeout(() => setAppliedMark(''), 2000)
    return () => window.clearTimeout(timer)
  }, [appliedMark])
  useEffect(() => {
    if (!copiedPath) return
    const timer = window.setTimeout(() => setCopiedPath(false), 1800)
    return () => window.clearTimeout(timer)
  }, [copiedPath])
  const lastLayoutKey = `${shownCard.name}|${shownPanel.name}`
  const prevLayoutKey = useMemo(() => ({ rowId: row.rowId, key: lastLayoutKey }), [row.rowId])
  useEffect(() => {
    if (prevLayoutKey.rowId === row.rowId && prevLayoutKey.key !== lastLayoutKey) {
      prevLayoutKey.key = lastLayoutKey
      flashApplied('layout')
    }
  }, [row.rowId, lastLayoutKey, prevLayoutKey])
  const appliedPill = (mark: 'kind' | 'layout') =>
    appliedMark === mark ? (
      <span className="applied-pill" role="status">
        <Icon name="check" size={12} />
        {tr('已套用')}
      </span>
    ) : null
  return (
    <Stack
      gap="md"
      className="folder-settings"
      onKeyDown={(event) => {
        if (isShortcut(event, 'edit.save') && fieldDirty) {
          event.preventDefault()
          if (!disabled) void save()
        }
      }}
    >
      {/* R-549: compact single-line copyable path header. */}
      <div className="folder-settings-intro">
        <button
          type="button"
          className="path-copy-button"
          title={row.path}
          aria-label={tr('複製路徑：{0}', row.path)}
          onClick={() => {
            void navigator.clipboard?.writeText(row.path).catch(() => {})
            setCopiedPath(true)
          }}
        >
          <span className="path-line">{row.path}</span>
          <Icon name={copiedPath ? 'check' : 'copy'} size={12} />
          {copiedPath && (
            <Badge size="xs" variant="light" color="teal">
              {tr('已複製')}
            </Badge>
          )}
        </button>
        {(row.error || row.readonly || row.stopped) && (
          <Badge size="xs" variant="light" color={row.error ? 'red' : 'orange'}>
            {row.error ? tr('需要處理') : row.readonly ? tr('受保護') : tr('已停止記錄')}
          </Badge>
        )}
      </div>
      {row.error && (
        <div className="ui-banner is-warning">
          <Text size="xs">{tr(row.error)}</Text>
        </div>
      )}
      {error && (
        <div className="ui-banner is-warning" style={{ justifyContent: 'space-between' }}>
          <Text size="xs">{error}</Text>
          <TipIconButton
            label={tr('關閉')}
            size="xs"
            variant="subtle"
            color="gray"
            onClick={() => setError('')}
          >
            <Icon name="close" size={13} />
          </TipIconButton>
        </div>
      )}
      {/* R-508 / R-595: only while it is still a question; a confirmed game or tool is settled. */}
      {!isGame && row.boundary && row.record?.details?.boundary?.state !== 'root' && (
        <div className="ui-banner is-info folder-boundary-note">
          <Stack gap={6} style={{ width: '100%' }}>
            <Text size="xs">
              {row.boundary.tool
                ? tr('偵測到工具（程式），為了保護內部檔案，不會在裡面建立資訊。')
                : tr('偵測到遊戲，為了保護內部檔案，不會在裡面建立資訊。')}
            </Text>
            <Group gap="xs">
              <Button size="compact-xs" disabled={disabled} onClick={() => boundary('root')}>
                {tr('確認為遊戲')}
              </Button>
              <Button
                size="compact-xs"
                variant="default"
                disabled={disabled}
                onClick={() => boundary('not-game')}
              >
                {tr('不是遊戲')}
              </Button>
              <Button size="compact-xs" variant="subtle" onClick={() => setTab('advanced')}>
                {tr('更多選項')}
              </Button>
            </Group>
          </Stack>
        </div>
      )}
      {/* R-541: compact single-line collapsible "still to add" bar. */}
      {todo.length > 0 && (
        <details className="folder-todo-bar" aria-label={tr('還可以補上')}>
          <summary>
            <Badge size="xs" variant="light" color="blue">
              {tr('還缺 {0} 項', todo.length)}
            </Badge>
            <span className="folder-todo-summary">{todo.map((item) => item.text).join(' · ')}</span>
          </summary>
          <Stack gap={6} mt={8}>
            {todo.map((item) => (
              <Group key={item.key} justify="space-between" wrap="nowrap" gap="xs">
                <Text size="xs">{item.text}</Text>
                <Button size="compact-xs" variant="light" onClick={item.go}>
                  {item.button}
                </Button>
              </Group>
            ))}
          </Stack>
        </details>
      )}
      <Tabs value={tab} onChange={setTab} keepMounted={false}>
        <Tabs.List>
          <Tabs.Tab value="fields">
            {tr('資料')}
            {fieldDirty && <span className="tab-dirty-dot" role="img" aria-label={tr('未保存')} />}
            {privateValues && (
              <Badge ml={5} size="xs" color="orange">
                {tr('私有')}
              </Badge>
            )}
          </Tabs.Tab>
          {row.record && <Tabs.Tab value="appearance">{tr('類型與版面')}</Tabs.Tab>}
          {showImages && <Tabs.Tab value="images">{tr('圖片')}</Tabs.Tab>}
          {isGame && <Tabs.Tab value="game">{tr('遊戲操作')}</Tabs.Tab>}
          <Tabs.Tab value="advanced">{tr('進階')}</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="fields" pt="sm">
          <Stack gap="sm">
            {/* R-561 / R-568: unified top bar puts the scope switch beside the import toggle while the expanded panel uses full width. */}
            <FolderSourceImport
              importer={importer}
              row={row}
              busy={busy}
              disabled={disabled}
              fieldDirty={fieldDirty}
              openSignal={importSignal}
              kind={folderKind}
              run={run}
              setError={setError}
              rightSlot={
                (shared ||
                  privateValues ||
                  !!row.record?.projectOverrides[row.projectId]?.length) && (
                  <Tooltip
                    label={
                      privateValues ? tr('只有這個專案看得到。') : tr('其他專案也會看到這些修改。')
                    }
                  >
                    <SegmentedControl
                      size="xs"
                      className="data-scope-switch"
                      aria-label={tr('資料範圍')}
                      value={privateValues ? 'private' : 'shared'}
                      disabled={disabled}
                      data={[
                        { value: 'shared', label: tr('共用') },
                        { value: 'private', label: tr('僅此專案') },
                      ]}
                      onChange={(value) => {
                        if (
                          !fieldDirty ||
                          window.confirm(tr('切換後，還沒保存的修改會不見，確定嗎？'))
                        ) {
                          setValues({})
                          setPrivate(value === 'private')
                        }
                      }}
                    />
                  </Tooltip>
                )
              }
            />
            {fieldDirty && (
              <Text size="xs" c="dimmed">
                {tr('先保存或放棄下方未保存的變更，才能套用網站資料。')}
              </Text>
            )}
            {(() => {
              const mine = ownFields.filter(
                (f) =>
                  !groupOfField(project, f.attributeId) &&
                  (isFilled(effective(f.attributeId)) || editedFields.includes(f.attributeId))
              )
              const hasGroups = (project.fieldGroups?.length ?? 0) > 0
              if (!mine.length && !emptyOwnFields.length && !hasGroups) return null
              return (
                <section className="own-fields" aria-label={tr('你的欄位')}>
                  <div className="data-section-header">
                    <Text size="xs" fw={600} c="dimmed" className="data-section-title">
                      {tr('自建欄位')}
                    </Text>
                    {emptyOwnFields.length > 0 && (
                      <Menu position="bottom-end" shadow="md">
                        <Menu.Target>
                          <Button
                            size="compact-xs"
                            variant="subtle"
                            disabled={disabled}
                            leftSection={<Icon name="plus" size={12} />}
                          >
                            {tr('填入其他 ({0})', emptyOwnFields.length)}
                          </Button>
                        </Menu.Target>
                        <Menu.Dropdown>
                          {emptyOwnFields.map((field) => (
                            <Menu.Item
                              key={field.attributeId}
                              onClick={() =>
                                setEditedFields((ids) =>
                                  ids.includes(field.attributeId)
                                    ? ids
                                    : [...ids, field.attributeId]
                                )
                              }
                            >
                              {fieldLabel(field.attributeId)}
                            </Menu.Item>
                          ))}
                        </Menu.Dropdown>
                      </Menu>
                    )}
                  </div>
                  {hasGroups && <Stack gap="xs">{renderFieldGroups()}</Stack>}
                  {mine.length > 0 ? (
                    <Stack gap="xs">{mine.map((f) => renderField(f))}</Stack>
                  ) : (
                    !hasGroups && (
                      <Text size="xs" c="dimmed">
                        {tr('尚未填寫自建欄位，可點右上角填入。')}
                      </Text>
                    )
                  )}
                </section>
              )
            })()}
            {renderSites()}
            {!mainFields.length && !project.fieldGroups?.length && !siteFields.length && (
              <Group justify="space-between" wrap="nowrap" gap="xs">
                <Text c="dimmed" size="sm">
                  {tr('這個專案還沒有欄位。')}
                </Text>
                <Group gap={6} wrap="nowrap">
                  <Button
                    size="compact-sm"
                    variant="filled"
                    loading={spinning === 'commonFields'}
                    disabled={(busy && pending !== 'commonFields') || fieldDirty}
                    onClick={() =>
                      void runPending('commonFields', () =>
                        act({
                          action: 'saveProject',
                          project: syncPresetDraft(
                            addCommonFields(presetDraft(project), commonFieldNames())
                          ),
                        })
                      )
                    }
                  >
                    {tr('加入常用欄位')}
                  </Button>
                  {onEditLayout && (
                    <Button size="compact-sm" variant="light" onClick={onEditLayout}>
                      {tr('新增欄位')}
                    </Button>
                  )}
                </Group>
              </Group>
            )}
            {fieldDirty && (
              <div className="settings-savebar" role="region" aria-label={tr('未保存的變更')}>
                <Text size="sm">{tr('有 {0} 項未保存', changedCount)}</Text>
                <Group gap="xs" wrap="nowrap">
                  <Button variant="default" disabled={busy} onClick={() => setValues({})}>
                    {tr('放棄')}
                  </Button>
                  <Button
                    disabled={disabled && pending !== 'save'}
                    loading={spinning === 'save'}
                    onClick={() => void runPending('save', save)}
                  >
                    {tr('保存')}
                    {privateValues ? tr('此專案資料') : tr('欄位資料')}
                  </Button>
                </Group>
              </div>
            )}
          </Stack>
        </Tabs.Panel>
        {/* Folder type and card layout: how this folder looks, apart from its data (R-235, R-593). */}
        <Tabs.Panel value="appearance" pt="sm">
          <Stack gap="sm">
            {row.record && (
              <section className="ui-card">
                <div className="ui-card-header">
                  <Group gap={6} wrap="nowrap">
                    <Icon
                      name={
                        (
                          {
                            game: 'game',
                            book: 'book',
                            music: 'music',
                            video: 'video',
                            general: 'folder',
                          } as const
                        )[folderKind] ?? 'folder'
                      }
                      size={14}
                    />
                    <HelpLabel
                      label={
                        <Text size="sm" fw={600}>
                          {tr('資料夾類型')}
                        </Text>
                      }
                      help={tr('決定點開時的畫面，例如遊戲、漫畫、音樂。')}
                    />
                  </Group>
                  {appliedPill('kind')}
                </div>
                <div className="ui-card-body">
                  <Select
                    size="xs"
                    aria-label={tr('資料夾類型')}
                    allowDeselect={false}
                    value={row.record.details?.kind ?? 'auto'}
                    data={[
                      {
                        value: 'auto',
                        label: tr('自動（偵測為 {0}）', kindLabel[detectedKind.kind]),
                      },
                      ...folderKinds.map((kind) => ({ value: kind, label: kindLabel[kind] })),
                    ]}
                    disabled={disabled || fieldDirty}
                    onChange={(value) =>
                      value &&
                      void run({
                        action: 'folderKind',
                        rowId: row.rowId,
                        revision: row.record!.revision,
                        kind: value === 'auto' ? null : (value as (typeof folderKinds)[number]),
                      }).then((r) => r && flashApplied('kind'))
                    }
                  />
                </div>
              </section>
            )}
            {row.record && (
              <section
                className="ui-card folder-layouts"
                role="group"
                aria-label={tr('此資料夾的版面')}
              >
                <div className="ui-card-header">
                  <Group gap={6} wrap="nowrap">
                    <Icon name="layout" size={14} />
                    <HelpLabel
                      label={
                        <Text size="sm" fw={600}>
                          {tr('此資料夾的版面')}
                        </Text>
                      }
                      help={tr('要換卡片或詳情的樣子，按下面的按鈕。')}
                    />
                  </Group>
                  {appliedPill('layout')}
                </div>
                <div className="ui-list">
                  <div className="ui-list-row">
                    <div className="folder-layout-row-info">
                      <Group gap={6} wrap="nowrap">
                        <Text size="xs" c="dimmed">
                          {tr('卡片')}
                        </Text>
                        <Text size="xs" fw={600}>
                          {shownCard.name}
                        </Text>
                      </Group>
                      <Text size="xs" c="dimmed">
                        {shownCard.source}
                      </Text>
                    </div>
                    {onLayoutConfig && (
                      <Button
                        size="compact-xs"
                        variant="default"
                        aria-label={tr('卡片版面配置…')}
                        disabled={busy || fieldDirty}
                        leftSection={<Icon name="layout" size={12} />}
                        onClick={() => onLayoutConfig('card')}
                      >
                        {tr('配置…')}
                      </Button>
                    )}
                  </div>
                  <div className="ui-list-row">
                    <div className="folder-layout-row-info">
                      <Group gap={6} wrap="nowrap">
                        <Text size="xs" c="dimmed">
                          {tr('詳情')}
                        </Text>
                        <Text size="xs" fw={600}>
                          {shownPanel.name}
                        </Text>
                      </Group>
                      <Text size="xs" c="dimmed">
                        {shownPanel.source}
                      </Text>
                    </div>
                    {onLayoutConfig && (
                      <Button
                        size="compact-xs"
                        variant="default"
                        aria-label={tr('詳情版面配置…')}
                        disabled={busy || fieldDirty}
                        leftSection={<Icon name="layout" size={12} />}
                        onClick={() => onLayoutConfig('panel')}
                      >
                        {tr('配置…')}
                      </Button>
                    )}
                  </div>
                </div>
              </section>
            )}
          </Stack>
        </Tabs.Panel>
        <Tabs.Panel value="images" pt="sm">
          <FolderImages
            row={row}
            assets={assets}
            imageCells={imageCells}
            disabled={disabled}
            locked={fieldDirty}
            act={act}
            run={run}
            applied={appliedMark === 'cover'}
            onApplied={() => flashApplied('cover')}
          />
        </Tabs.Panel>
        <Tabs.Panel value="game" pt="md" keepMounted>
          <Stack gap="sm">
            <GameActionTargets
              key={row.rowId}
              row={row}
              project={project}
              disabled={disabled || fieldDirty}
              run={run}
              onDirty={setTargetDirty}
              canAddAction={
                !disabled && !fieldDirty && !targetDirty && gameActionTemplates(project).length < 30
              }
              onAddAction={(template) => {
                const next = [...gameActionTemplates(project), template]
                void act({
                  action: 'saveProject',
                  project: { ...project, actionTemplates: next },
                })
              }}
            />
            <GameExtraSettings
              row={row}
              disabled={disabled || fieldDirty || targetDirty}
              run={run}
            />
            <FolderBoundary row={row} disabled={disabled} boundary={boundary} />
          </Stack>
        </Tabs.Panel>
        <FolderAdvanced
          row={row}
          disabled={disabled}
          busy={busy}
          fieldDirty={fieldDirty}
          showBoundary={showBoundary}
          showToolMark={!isGame && !gameDetected && !!row.record && !row.readonly}
          boundary={boundary}
          act={act}
          error={error}
          setError={setError}
        />
      </Tabs>
    </Stack>
  )
}
