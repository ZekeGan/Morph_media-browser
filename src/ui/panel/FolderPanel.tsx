import { Badge, Button, Group, Select, Stack, Text } from '@mantine/core'
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useState } from 'react'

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
import { Banner } from '../common/Banner'
import { ConfirmBar } from '../common/ConfirmBar'
import { Details, Fold, FoldArrow, FoldIn } from '../common/Fold'
import { HelpLabel } from '../common/HelpTip'
import { Icon } from '../common/icons'
import { usePendingAction } from '../common/loadingFeedback'
import { EASE } from '../common/motion'
import { isReducedMotion } from '../common/moveItems'
import { SaveBar } from '../common/SaveBar'
import { Segments } from '../common/Segments'
import { isShortcut } from '../common/shortcuts'
import { SlidingTabs } from '../common/SlidingTabs'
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
import { FieldValueText, FolderFieldRow } from './FolderFieldRow'
import { FolderImages, useMissingCover } from './FolderImages'

type Act = (request: Request) => Promise<Response | undefined>
type Run = (request: ExplorerRequest) => Promise<ExplorerResponse | undefined>

// The user's own fields without a value shown at once; the rest are folded.
const EMPTY_SHOWN = 5

// The tab you were on stays when you move to another folder.
let lastTab = 'fields'

// Longer than any other motion: a hint where to look, which the eye may still be on its way to.
const HINT = 900

// R-795: goes to the box for a website's address, which can be typed in at once. The box is there a few frames after
// its part was asked to unfold.
function goToSourceSearch(framesLeft = 20) {
  const input = document.getElementById('folder-source-search')
  if (!input) {
    if (framesLeft) requestAnimationFrame(() => goToSourceSearch(framesLeft - 1))
    return
  }
  input.focus({ preventScroll: true })
  const isDirect = isReducedMotion()
  input.scrollIntoView({ block: 'center', behavior: isDirect ? 'instant' : 'smooth' })
  if (isDirect) return
  input.animate({ backgroundColor: 'var(--selected)', offset: 0 }, { duration: HINT, easing: EASE })
}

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
  // R-726: the field whose row is an input now, and what had been typed for it before, for Escape.
  const [editing, setEditing] = useState<{ id: string; typed: boolean; value: unknown }>()
  const [allEmpty, setAllEmpty] = useState(false)
  // Questions asked in place: removing a website's data, and changing the scope with unsaved values.
  const [removing, setRemoving] = useState<string>()
  const [scopeAsked, setScopeAsked] = useState(false)
  useEffect(() => {
    setEditing(undefined)
    setRemoving(undefined)
    setScopeAsked(false)
  }, [row.rowId, privateValues])
  useEffect(() => setAllEmpty(false), [row.rowId])
  const [tab, setTab] = useState(
    initialTab === 'source' ? 'fields' : initialTab === 'fields' ? lastTab : initialTab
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
    lastTab = tab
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
  const noCover = useMissingCover(row, isGame && !!row.record)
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
  useEffect(() => {
    // Each question is only for one of the two: with unsaved values, or without.
    if (fieldDirty) setRemoving(undefined)
    else setScopeAsked(false)
  }, [fieldDirty])
  const isFixed = row.readonly || row.stopped || !!row.error || !row.record
  const disabled = busy || isFixed
  const edit = (id: string, value: unknown) => setValues((v) => ({ ...v, [id]: value }))
  const forget = (id: string) =>
    setValues((all) => {
      if (!Object.hasOwn(all, id)) return all
      const next = { ...all }
      delete next[id]
      return next
    })
  const openRow = (id: string) =>
    setEditing({ id, typed: Object.hasOwn(values, id), value: values[id] })
  const closeRow = (id: string) => setEditing((now) => (now?.id === id ? undefined : now))
  const cancelRow = (id: string) => {
    if (editing?.id !== id) return
    if (editing.typed) edit(id, editing.value)
    else forget(id)
    closeRow(id)
  }
  const effective = (id: string) => (Object.hasOwn(values, id) ? values[id] : original[id])
  const attributes = rowFieldAttributes([row])
  const changedField = (id: string) =>
    Object.hasOwn(values, id) && JSON.stringify(values[id]) !== JSON.stringify(original[id])
  // A field being cleared stays until it is saved.
  const visibleField = (f: { attributeId: string }) =>
    isFilled(original[f.attributeId]) ||
    Object.hasOwn(values, f.attributeId) ||
    editing?.id === f.attributeId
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
      setEditing(undefined)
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
    forget(attributeId)
    closeRow(attributeId)
  }
  // One row, "name | value". `site`: the website whose card it is in, so its name is not repeated.
  const renderField = (f: (typeof fields)[number], site?: string) => {
    const id = f.attributeId
    const sharedAttr = row.record?.attributes.find((a) => a.attributeId === id)
    const attribute =
      (privateValues
        ? row.record?.projectOverrides[row.projectId]?.find((a) => a.attributeId === id)
        : undefined) ?? sharedAttr
    const hasSavedOriginal =
      !privateValues &&
      sharedAttr?.source === 'manual' &&
      !!sharedAttr.sourceRecord &&
      Object.hasOwn(sharedAttr.sourceRecord, 'originalValue')
    const changed = changedField(id)
    const hasDraftImportedChange =
      !privateValues && changed && sharedAttr?.source !== 'manual' && !!sharedAttr?.sourceRecord
    const byHand = attribute?.source === 'manual' && fieldSource(id, attributes) !== tr('自建')
    const label = fieldLabel(id)
    const suffix = '（' + site + '）'
    const value = effective(id)
    const binding = project.fieldBindings.find((one) => one.attributeId === id)
    const link = f.type === 'url' && typeof value === 'string' && /^https?:\/\//i.test(value)
    const restorable = hasSavedOriginal || hasDraftImportedChange
    return (
      <FolderFieldRow
        key={id}
        field={f}
        label={label}
        shortLabel={site && label.endsWith(suffix) ? label.slice(0, -suffix.length) : label}
        value={value}
        binding={binding}
        // R-223 stage 1: switching a text field's "multiple values" / "fixed options" does not rewrite saved values,
        // so a folder may still hold the old type; it is edited in that type and the note says why.
        note={
          binding && binding.type !== f.type && ['string', 'tags', 'enum'].includes(binding.type)
            ? tr('這個值是舊格式，保存時照舊格式存')
            : undefined
        }
        changed={changed}
        editing={editing?.id === id}
        disabled={disabled}
        onEdit={() => openRow(id)}
        onDone={() => closeRow(id)}
        onCancel={() => cancelRow(id)}
        onChange={(next) => edit(id, next)}
        onAddOption={(option) => void addOption(id, option)}
        tools={
          (byHand || restorable || link) && (
            <>
              {byHand && !changed && (
                <Badge size="xs" variant="light" color="blue">
                  {tr('已改')}
                </Badge>
              )}
              {restorable && (
                <TipIconButton
                  label={tr('恢復來源值')}
                  ariaLabel={tr('恢復來源值 {0}', label)}
                  size="sm"
                  variant="subtle"
                  color="gray"
                  disabled={disabled || (hasSavedOriginal && fieldDirty)}
                  onClick={() => void restoreField(id)}
                >
                  <Icon name="undo" size={13} />
                </TipIconButton>
              )}
              {link && (
                <TipIconButton
                  label={tr('在瀏覽器開啟')}
                  ariaLabel={tr('在瀏覽器開啟 {0}', label)}
                  size="sm"
                  variant="subtle"
                  color="gray"
                  onClick={() =>
                    void window.explorer
                      .request({ action: 'openExternal', url: value })
                      .catch((reason) => setError(String(reason)))
                  }
                >
                  <Icon name="external" size={13} />
                </TipIconButton>
              )}
            </>
          )
        }
      />
    )
  }
  // Websites' cards and field groups start folded so the Data tab stays short; what the user opens stays open until
  // another folder is shown (R-231).
  const [openSections, setOpenSections] = useState<string[]>([])
  useEffect(() => setOpenSections([]), [row.rowId])
  const toggleSection = (key: string) =>
    setOpenSections((now) =>
      now.includes(key) ? now.filter((item) => item !== key) : [...now, key]
    )
  // A field group is one row with the value shown; opened, it has every member's value and which one this folder shows
  // (saved in the project).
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
      const from = members.find((f) => f.attributeId === shown.attributeId)
      const open = openSections.includes('group:' + group.groupId)
      return (
        <div key={group.groupId} className="field-group-block" role="group" aria-label={group.name}>
          <button
            type="button"
            className="field-row field-row-main"
            aria-expanded={open}
            onClick={() => toggleSection('group:' + group.groupId)}
          >
            <span className="field-row-label" title={group.name}>
              {group.name}
            </span>
            <FieldValueText
              type={from?.type ?? 'string'}
              value={shown.value}
              binding={project.fieldBindings.find((one) => one.attributeId === from?.attributeId)}
            />
            <span className="field-row-tools">
              {shown.attributeId && <small>{tr('顯示「{0}」', alias(shown.attributeId))}</small>}
              {members.some((f) => changedField(f.attributeId)) && (
                <span className="tab-dirty-dot" role="img" aria-label={tr('未保存')} />
              )}
              <FoldArrow open={open} size={13} />
            </span>
          </button>
          <Fold open={open}>
            <div className="field-rows field-group-body">
              <div className="field-row">
                <div className="field-row-main">
                  <span className="field-row-label" title={tr('這個資料夾顯示')}>
                    {tr('這個資料夾顯示')}
                  </span>
                  <div className="field-row-input">
                    <Select
                      size="xs"
                      aria-label={tr('這個資料夾顯示')}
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
                          project: setGroupSource(
                            project,
                            folderId,
                            group.groupId,
                            value || undefined
                          ),
                        })
                      }
                    />
                    {shown.chosenEmpty && chosen && (
                      <small role="status">
                        {shown.attributeId
                          ? tr(
                              '指定的「{0}」目前沒有值，暫時依順序顯示「{1}」。',
                              alias(chosen),
                              alias(shown.attributeId)
                            )
                          : tr('指定的「{0}」目前沒有值。', alias(chosen))}
                      </small>
                    )}
                  </div>
                </div>
              </div>
              {members.map((f) => renderField(f))}
            </div>
          </Fold>
        </div>
      )
    })
  // Which website a field came from (its id prefix, or the import record), and the folder's address there.
  const providerOf = (attributeId: string) =>
    metadataSources.find((source) => attributeId.startsWith(source.id + '-'))?.id ??
    row.record?.attributes.find((a) => a.attributeId === attributeId)?.sourceRecord?.provider
  const own = tr('自建')
  const ownFields = fields.filter((f) => fieldSource(f.attributeId, attributes) === own)
  const siteFields = fields.filter((f) => fieldSource(f.attributeId, attributes) !== own)
  const refetch = (provider: string | undefined) => {
    const address =
      (provider &&
        row.record?.attributes.find((a) => a.attributeId === provider + '-source_url')?.value) ??
      row.record?.attributes.find((a) => providerOf(a.attributeId) === provider)?.sourceRecord?.url
    if (typeof address === 'string') importer.setSource(address)
    setImportSignal((n) => n + 1)
    goToSourceSearch()
  }
  const removeSite = (provider: string) => {
    if (!row.record) return
    setRemoving(undefined)
    void run({ action: 'removeSource', rowId: row.rowId, revision: row.record.revision, provider })
  }
  // A question in the place it is about, with the button that goes on (R-726).
  const confirmBar = (question: string, action: string, cancel: () => void, go: () => void) => (
    <ConfirmBar
      role="alert"
      question={question}
      action={action}
      color="red"
      isBusy={busy}
      onCancel={cancel}
      onConfirm={go}
    />
  )
  const fieldCard = (name: string, header: ReactNode, body: ReactNode, className: string) => (
    <section key={name} className={'ui-card field-card ' + className} aria-label={name}>
      <div className="ui-card-header">{header}</div>
      {body}
    </section>
  )
  const renderSites = () =>
    fieldSourceGroups(
      siteFields.filter((f) => visibleField(f)),
      attributes
    ).map(({ source, fields: items }) => {
      const provider = providerOf(items[0].attributeId)
      const open = openSections.includes('site:' + source)
      return fieldCard(
        source,
        <>
          <button
            type="button"
            className="field-card-title"
            aria-expanded={open}
            onClick={() => toggleSection('site:' + source)}
          >
            <FoldArrow open={open} size={13} />
            <strong>{source}</strong>
            <small>{tr('{0} 項', items.length)}</small>
            {items.some((f) => changedField(f.attributeId)) && !open && (
              <span className="tab-dirty-dot" role="img" aria-label={tr('未保存')} />
            )}
          </button>
          <Group gap={2} wrap="nowrap">
            <TipIconButton
              label={tr('重新取得')}
              ariaLabel={tr('重新取得 {0}', source)}
              size="sm"
              variant="subtle"
              color="gray"
              disabled={disabled}
              onClick={() => refetch(provider)}
            >
              <Icon name="refresh" size={13} />
            </TipIconButton>
            {provider && (
              <TipIconButton
                label={tr('移除這個來源的資料')}
                size="sm"
                variant="subtle"
                color="red"
                disabled={disabled || fieldDirty}
                onClick={() => setRemoving(source)}
              >
                <Icon name="trash" size={13} />
              </TipIconButton>
            )}
          </Group>
        </>,
        <>
          <FoldIn>
            {removing === source &&
              provider &&
              confirmBar(
                tr('移除「{0}」匯入的資料？你手動修改過的欄位會保留。', source),
                tr('移除'),
                () => setRemoving(undefined),
                () => removeSite(provider)
              )}
          </FoldIn>
          <Fold open={open}>
            <div className="field-rows">{items.map((f) => renderField(f, source))}</div>
          </Fold>
        </>,
        'site-fields'
      )
    })
  // The user's own fields: all with a value, and the first few without one.
  const renderOwnFields = () => {
    const single = ownFields.filter((f) => !groupOfField(project, f.attributeId))
    const empty = single.filter((f) => configured.has(f.attributeId) && !visibleField(f))
    const folded = allEmpty ? [] : empty.slice(EMPTY_SHOWN)
    const shown = single.filter(
      (f) => visibleField(f) || (empty.includes(f) && !folded.includes(f))
    )
    const groups = project.fieldGroups?.length ?? 0
    return fieldCard(
      tr('你的欄位'),
      <>
        <Text size="sm" fw={600}>
          {tr('自建欄位')}
        </Text>
        {onEditLayout && (
          <TipIconButton
            label={tr('新增欄位')}
            size="sm"
            variant="subtle"
            color="gray"
            onClick={onEditLayout}
          >
            <Icon name="plus" size={13} />
          </TipIconButton>
        )}
      </>,
      <div className="field-rows">
        {groups > 0 && renderFieldGroups()}
        {shown.map((f) => renderField(f))}
        {folded.length > 0 && (
          <button type="button" className="field-rows-more" onClick={() => setAllEmpty(true)}>
            {tr('顯示其餘 {0} 項', folded.length)}
          </button>
        )}
        {!groups && !single.length && <p className="field-rows-none">{tr('還沒有自建欄位。')}</p>}
      </div>,
      'own-fields'
    )
  }
  const noFields = !mainFields.length && !project.fieldGroups?.length && !siteFields.length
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
  // R-824: also while the app is busy for a moment; without the bar everything below it would move up and back.
  if (row.record && !isFixed) {
    const launchGapNow = isGame ? launchGap(project, row.record.details?.targets) : undefined
    if (launchGapNow) {
      todo.push({
        key: 'launch',
        text: launchGapNow === 'action' ? tr('尚未設定啟動操作') : tr('尚未指定啟動檔'),
        button: launchGapNow === 'action' ? tr('新增啟動操作') : tr('指定啟動檔'),
        go: () => setTab('game'),
      })
    }
    if (noCover) {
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
          goToSourceSearch()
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
      {row.error && <Banner kind="warning">{tr(row.error)}</Banner>}
      <FoldIn>
        {error && (
          <Banner kind="warning" onClose={() => setError('')}>
            {error}
          </Banner>
        )}
      </FoldIn>
      {/* R-508 / R-595: only while it is still a question; a confirmed game or tool is settled. */}
      {!isGame && row.boundary && row.record?.details?.boundary?.state !== 'root' && (
        <Banner kind="info">
          <Stack gap={6}>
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
        </Banner>
      )}
      {/* R-541: compact single-line collapsible "still to add" bar. */}
      {todo.length > 0 && (
        <Details
          className="folder-todo-bar"
          aria-label={tr('還可以補上')}
          summary={
            <>
              <Badge size="xs" variant="light" color="gray">
                {tr('還缺 {0} 項', todo.length)}
              </Badge>
              <span className="folder-todo-summary">
                {todo.map((item) => item.text).join(' · ')}
              </span>
            </>
          }
        >
          <Stack gap={6} mt={8}>
            {todo.map((item) => (
              <Group key={item.key} justify="space-between" wrap="nowrap" gap="xs">
                <Text size="xs">{item.text}</Text>
                <Button size="compact-xs" variant="default" onClick={item.go}>
                  {item.button}
                </Button>
              </Group>
            ))}
          </Stack>
        </Details>
      )}
      <SlidingTabs
        value={tab}
        onChange={setTab}
        // Its unsaved values live in the tab itself.
        keep={['game']}
        keepFromStart
        tabs={[
          {
            value: 'fields',
            label: (
              <>
                {tr('資料')}
                {fieldDirty && (
                  <span className="tab-dirty-dot" role="img" aria-label={tr('未保存')} />
                )}
                {privateValues && (
                  <Badge ml={5} size="xs" variant="light" color="orange">
                    {tr('私有')}
                  </Badge>
                )}
              </>
            ),
            panel: () => (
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
                      <Segments
                        className="data-scope-switch"
                        label={tr('資料範圍')}
                        value={privateValues ? 'private' : 'shared'}
                        disabled={disabled}
                        options={[
                          {
                            value: 'shared',
                            label: tr('共用'),
                            tip: tr('其他專案也會看到這些修改。'),
                          },
                          {
                            value: 'private',
                            label: tr('僅此專案'),
                            tip: tr('只有這個專案看得到。'),
                          },
                        ]}
                        onChange={(value) => {
                          if (fieldDirty) {
                            setScopeAsked(value !== (privateValues ? 'private' : 'shared'))
                          } else setPrivate(value === 'private')
                        }}
                      />
                    )
                  }
                />
                <FoldIn>
                  {scopeAsked &&
                    confirmBar(
                      tr('切換後，還沒保存的修改會不見，確定嗎？'),
                      tr('切換'),
                      () => setScopeAsked(false),
                      () => {
                        setValues({})
                        setPrivate(!privateValues)
                      }
                    )}
                </FoldIn>
                {fieldDirty && (
                  <Text size="xs" c="dimmed">
                    {tr('先保存或放棄下方未保存的變更，才能套用網站資料。')}
                  </Text>
                )}
                {(!noFields || ownFields.length > 0) && renderOwnFields()}
                {renderSites()}
                {noFields && (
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
                        <Button size="compact-sm" variant="default" onClick={onEditLayout}>
                          {tr('新增欄位')}
                        </Button>
                      )}
                    </Group>
                  </Group>
                )}
                <SaveBar isShown={fieldDirty} label={tr('未保存的變更')}>
                  <Text size="xs">{tr('有 {0} 項未保存', changedCount)}</Text>
                  <Group gap="xs" wrap="nowrap">
                    <Button
                      size="xs"
                      variant="default"
                      disabled={busy}
                      onClick={() => {
                        setValues({})
                        setEditing(undefined)
                      }}
                    >
                      {tr('放棄')}
                    </Button>
                    <Button
                      size="xs"
                      aria-label={tr('保存') + (privateValues ? tr('此專案資料') : tr('欄位資料'))}
                      disabled={disabled && pending !== 'save'}
                      loading={spinning === 'save'}
                      onClick={() => void runPending('save', save)}
                    >
                      {tr('保存')}
                    </Button>
                  </Group>
                </SaveBar>
              </Stack>
            ),
          },
          // Folder type and card layout: how this folder looks, apart from its data (R-235, R-593).
          !!row.record && {
            value: 'appearance',
            label: tr('類型與版面'),
            panel: () => (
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
            ),
          },
          showImages && {
            value: 'images',
            label: tr('圖片'),
            panel: () => (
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
            ),
          },
          isGame && {
            value: 'game',
            label: tr('遊戲操作'),
            panel: () => (
              <Stack gap="sm">
                <GameActionTargets
                  key={row.rowId}
                  row={row}
                  project={project}
                  disabled={disabled || fieldDirty}
                  run={run}
                  onDirty={setTargetDirty}
                  canAddAction={
                    !disabled &&
                    !fieldDirty &&
                    !targetDirty &&
                    gameActionTemplates(project).length < 30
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
            ),
          },
          {
            value: 'advanced',
            label: tr('進階'),
            panel: () => (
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
            ),
          },
        ]}
      />
    </Stack>
  )
}
