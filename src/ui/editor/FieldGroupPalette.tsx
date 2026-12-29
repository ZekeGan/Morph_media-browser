import { Button, Menu, TextInput, Tooltip, UnstyledButton } from '@mantine/core'
import { useEffect, useState } from 'react'

import { groupValue } from '../../shared/cells'
import {
  addToGroup,
  createGroup,
  dissolveGroup,
  freeGroupName,
  type GroupRefusal,
  groupType,
  joinRefusal,
  moveGroup,
  removeFromGroup,
  renameGroup,
  reorderGroup,
} from '../../shared/fieldGroups'
import {
  type Attribute,
  type FieldGroup,
  fieldValue,
  type FolderRow,
  type Project,
} from '../../shared/model'

import { Icon } from '../common/icons'
import { ItemMoves } from '../common/moveItems'
import { TipIconButton } from '../common/TipIconButton'
import { useListDrag } from '../common/useListDrag'
import { t as tr } from '../i18n'
import { fieldSource } from './fieldSources'
import { type FieldUse, purposeGlyph, usesSummary, yesNo } from './fieldTypes'

type Binding = Project['fieldBindings'][number]

// One line of the previewed folder's value for a field; long values are cut with "…" and shown whole on hover.
export function FieldValuePreview({
  value,
  binding,
}: {
  value: unknown
  // A yes/no field's own wording (R-234).
  binding?: { trueLabel?: string; falseLabel?: string }
}) {
  const text = Array.isArray(value)
    ? value.map(String).join(', ')
    : typeof value === 'boolean'
      ? yesNo(value, binding)
      : value == null
        ? ''
        : String(value)
  const clean = text.replace(/\s+/g, ' ').trim()
  return (
    <span
      className={clean ? 'palette-field-value' : 'palette-field-value is-empty'}
      title={clean ? clean.slice(0, 2000) : undefined}
    >
      {clean || tr('沒有值')}
    </span>
  )
}

export function refusalText(refusal: GroupRefusal | string) {
  return refusal === 'type'
    ? tr('格式不同的欄位不能放進同一組（文字和標籤可以）')
    : refusal === 'full'
      ? tr('一個群組最多 {0} 個欄位', 20)
      : refusal === 'name'
        ? tr('群組名稱需為 1～100 字，且不可與欄位或其他群組重複')
        : tr('這個欄位已在群組裡')
}

// The field being dragged in the field lists (dataTransfer cannot be read while dragging over a target).
let dragged: { attributeId?: string; groupId?: string; member?: string } = {}

export const fieldDrag = {
  start: (value: typeof dragged) => (dragged = value),
  end: () => (dragged = {}),
  current: () => dragged,
}

// Group changes for the editor: fields not added to the project yet are added first, in the same undo step.
export function useGroupActions({
  draft,
  change,
  bindSource,
  setError,
  onCreated,
}: {
  draft: Project
  change: (next: Project) => void
  bindSource: (bindings: Project['fieldBindings'], source: Binding) => Project['fieldBindings']
  setError: (message: string) => void
  // A new group made by a drag opens at once, so it can be named.
  onCreated?: (groupId: string | undefined) => void
}) {
  const bound = (fields: Binding[]) => ({
    ...draft,
    fieldBindings: fields.reduce(bindSource, draft.fieldBindings),
  })
  const attempt = (make: () => Project) => {
    try {
      change(make())
      setError('')
      return true
    } catch (error) {
      setError(refusalText(error instanceof Error ? error.message : String(error)))
      return false
    }
  }
  return {
    onCreated,
    refuse: (refusal: GroupRefusal) => setError(refusalText(refusal)),
    // A new group of the given fields, named after the first; returns its ID.
    create(fields: Binding[]) {
      const next = bound(fields)
      const groupId = crypto.randomUUID()
      const first = next.fieldBindings.find((f) => f.attributeId === fields[0].attributeId)
      const name = freeGroupName(next, tr('{0} 群組', first?.alias ?? fields[0].alias))
      return attempt(() =>
        createGroup(
          next,
          fields.map((f) => f.attributeId),
          name,
          groupId
        )
      )
        ? groupId
        : undefined
    },
    join(groupId: string, field: Binding, index?: number) {
      return attempt(() => addToGroup(bound([field]), groupId, field.attributeId, index))
    },
    remove(attributeId: string) {
      return attempt(() => removeFromGroup(draft, attributeId))
    },
    reorder(groupId: string, memberIds: string[]) {
      return attempt(() => reorderGroup(draft, groupId, memberIds))
    },
    moveBeside(groupId: string, besideId: string, isAfter: boolean) {
      return attempt(() => moveGroup(draft, groupId, besideId, isAfter))
    },
    rename(groupId: string, name: string) {
      return attempt(() => renameGroup(draft, groupId, name))
    },
    dissolve(groupId: string) {
      return attempt(() => dissolveGroup(draft, groupId))
    },
    refusal(target: { groupId: string } | { attributeId: string }, field: Binding) {
      // A field not added yet is checked by its type alone.
      const next = bound([field])
      if ('attributeId' in target && target.attributeId === field.attributeId) return 'same'
      return joinRefusal(next, target, field.attributeId)
    },
  }
}

export type GroupActions = ReturnType<typeof useGroupActions>

// Where a dragged field would land on a row: start a group with it, join the group, or be refused (with why).
export type DropState = 'ok' | 'refused' | undefined

export function useDropTarget(
  actions: GroupActions,
  target: { groupId: string } | { attributeId: string },
  fieldOf: (attributeId: string) => Binding | undefined
) {
  const [over, setOver] = useState<DropState>()
  return { over, props: dropHandlers(actions, target, fieldOf, setOver) }
}

export function dropHandlers(
  actions: GroupActions,
  target: { groupId: string } | { attributeId: string },
  fieldOf: (attributeId: string) => Binding | undefined,
  setOver: (state: DropState) => void
) {
  return {
    onDragOver: (event: React.DragEvent) => {
      const now = fieldDrag.current()
      const moving = now.attributeId && !now.member ? fieldOf(now.attributeId) : undefined
      if (!moving) return
      const refusal = actions.refusal(target, moving)
      if (refusal === 'same') return
      event.preventDefault()
      event.dataTransfer.dropEffect = refusal ? 'none' : 'move'
      setOver(refusal ? 'refused' : 'ok')
    },
    onDragLeave: () => setOver(undefined),
    onDrop: (event: React.DragEvent) => {
      setOver(undefined)
      const now = fieldDrag.current()
      const moving = now.attributeId && !now.member ? fieldOf(now.attributeId) : undefined
      if (!moving) return
      event.preventDefault()
      event.stopPropagation()
      fieldDrag.end()
      const refusal = actions.refusal(target, moving)
      if (refusal === 'same') return
      if (refusal) return actions.refuse(refusal)
      if ('groupId' in target) actions.join(target.groupId, moving)
      else {
        const into = fieldOf(target.attributeId)
        if (into) actions.onCreated?.(actions.create([into, moving]))
      }
    },
  }
}

export function UseCount({ uses }: { uses: FieldUse[] }) {
  const text = tr('使用 {0} 次', uses.length)
  return uses.length ? (
    <Tooltip label={usesSummary(uses)}>
      <span>{text}</span>
    </Tooltip>
  ) : (
    <span>{text}</span>
  )
}

// The groups put in a new order by dragging or with Alt+↑／↓ (R-816), in the left panel and in the field window. `groups`
// are the ones shown: with a search on, the one dropped on decides the place among all of them.
export function useGroupOrder(groups: FieldGroup[], actions: GroupActions) {
  const move = (from: number, to: number) => {
    if (to < 0 || to >= groups.length || to === from) return
    actions.moveBeside(groups[from].groupId, groups[to].groupId, to > from)
  }
  const { list, row, grip } = useListDrag<HTMLDivElement>(move)
  return {
    ref: list.ref,
    list,
    move,
    // Where another group can be dropped; a dragged field is left to dropHandlers.
    place: row,
    // `start` adds what else the drag carries (a component for the card, its picture).
    grip: (index: number, start?: (event: React.DragEvent<HTMLElement>) => void) => {
      const { draggable, onDragStart, onDragEnd } = grip(index, !!start)
      const { groupId } = groups[index]
      return {
        draggable,
        onDragStart: (event: React.DragEvent<HTMLElement>) => {
          onDragStart(event)
          // Not the row number: on the card plain text is a kind of component.
          event.dataTransfer.clearData('text/plain')
          event.dataTransfer.setData('application/x-media-viewer-group', groupId)
          fieldDrag.start({ groupId })
          start?.(event)
        },
        onDragEnd: () => {
          onDragEnd()
          fieldDrag.end()
        },
      }
    },
    keys: (index: number) => ({
      'data-alt-arrows': true,
      'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown',
      onKeyDown: (event: React.KeyboardEvent) => {
        if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
        event.preventDefault()
        move(index, index + (event.key === 'ArrowUp' ? -1 : 1))
      },
    }),
  }
}

// A group row looks like a field row; only its picture differs (the accent colour, a stack of layers).
export function GroupRow({
  group,
  index,
  isLast,
  order,
  project,
  preview,
  actions,
  fieldOf,
  open,
  rename,
  manage,
  dragImage,
  kind,
}: {
  group: FieldGroup
  // Its place among the groups shown.
  index: number
  isLast: boolean
  order: ReturnType<typeof useGroupOrder>
  project: Project
  preview?: FolderRow
  actions: GroupActions
  fieldOf: (attributeId: string) => Binding | undefined
  open: () => void
  rename: () => void
  manage: () => void
  dragImage: (event: React.DragEvent<HTMLElement>) => void
  kind?: string
}) {
  const drop = useDropTarget(actions, { groupId: group.groupId }, fieldOf)
  const place = order.place(index)
  const shown = preview ? groupValue(project, group, preview) : undefined
  return (
    <div
      className={
        'palette-item palette-row palette-field palette-group' +
        (drop.over ? ' is-drop-' + drop.over : '') +
        place.className
      }
      data-group-id={group.groupId}
      data-move={group.groupId}
      {...order.grip(index, (e) => {
        if (kind) e.dataTransfer.setData('text/plain', kind)
        // Copied onto the card, moved among the groups.
        e.dataTransfer.effectAllowed = 'copyMove'
        dragImage(e)
      })}
      // A field joins this group, another group lands before or after it; each ignores the other.
      onDragOver={(e) => {
        drop.props.onDragOver(e)
        place.onDragOver(e)
      }}
      onDragLeave={drop.props.onDragLeave}
      onDrop={(e) => {
        drop.props.onDrop(e)
        place.onDrop(e)
      }}
    >
      <UnstyledButton
        className="palette-row-main"
        title={tr('{0} · 群組，{1} 個欄位', group.name, group.memberIds.length)}
        aria-label={tr('打開群組 {0}', group.name)}
        onClick={open}
        {...order.keys(index)}
      >
        <span className="palette-row-icon is-group" aria-hidden>
          <Icon name="layers" size={14} />
        </span>
        <span className="palette-row-text">
          <span className="palette-field-name">{group.name}</span>
          {preview ? (
            <FieldValuePreview
              value={shown?.value}
              binding={project.fieldBindings.find((f) => f.attributeId === shown?.attributeId)}
            />
          ) : (
            <span className="palette-row-meta">{tr('{0} 個欄位', group.memberIds.length)}</span>
          )}
        </span>
      </UnstyledButton>
      <Menu position="bottom-end" withinPortal>
        <Menu.Target>
          <TipIconButton
            label={tr('群組操作')}
            className="palette-row-more"
            variant="subtle"
            color="gray"
            size={24}
            aria-label={tr('群組操作 {0}', group.name)}
          >
            <Icon name="more" size={14} />
          </TipIconButton>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item leftSection={<Icon name="layers" size={14} />} onClick={open}>
            {tr('打開群組')}
          </Menu.Item>
          <Menu.Item leftSection={<Icon name="edit" size={14} />} onClick={rename}>
            {tr('重新命名群組')}
          </Menu.Item>
          <Menu.Item leftSection={<Icon name="settings" size={14} />} onClick={manage}>
            {tr('群組設定…')}
          </Menu.Item>
          <Menu.Item disabled={index === 0} onClick={() => order.move(index, index - 1)}>
            {tr('上移')}
          </Menu.Item>
          <Menu.Item disabled={isLast} onClick={() => order.move(index, index + 1)}>
            {tr('下移')}
          </Menu.Item>
          <Menu.Item
            color="red"
            leftSection={<Icon name="close" size={14} />}
            onClick={() => actions.dissolve(group.groupId)}
          >
            {tr('解散群組')}
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
    </div>
  )
}

// The members of one group put in a new order by dragging (also in the field window, R-771): a line shows where the
// row will land, and the rows move after the drop (R-788). The row is marked as this group's member with fieldDrag, so
// no other group or field takes it.
export function useMemberOrder(group: FieldGroup, actions: GroupActions) {
  const move = (from: string, to: number) => {
    const ids = group.memberIds.filter((id) => id !== from)
    ids.splice(Math.max(0, Math.min(ids.length, to)), 0, from)
    actions.reorder(group.groupId, ids)
  }
  const drag = useListDrag((from, to) => move(group.memberIds[from], to))
  // Spread on each row. `start` adds what else the drag carries (a component for the card, its picture).
  const row = (
    id: string,
    index: number,
    start?: (event: React.DragEvent<HTMLElement>) => void
  ) => {
    const grip = drag.grip(index, !!start)
    return {
      ...drag.row(index),
      'data-move': id,
      draggable: grip.draggable,
      onDragStart: (event: React.DragEvent<HTMLElement>) => {
        grip.onDragStart(event)
        // The list's own plain text is the row number; dropped on the card it would read as a kind of component.
        event.dataTransfer.clearData('text/plain')
        event.dataTransfer.setData('application/x-media-viewer-field', id)
        fieldDrag.start({ attributeId: id, member: group.groupId })
        start?.(event)
      },
      onDragEnd: () => {
        grip.onDragEnd()
        fieldDrag.end()
      },
    }
  }
  return { ref: drag.ref, list: drag.list, move, row }
}

// An opened group: its name, its members in order (drag or the menu to reorder), which one the previewed folder
// shows, and a way back. Members can still be put on the card one by one.
export function GroupView({
  group,
  project,
  preview,
  attributes,
  actions,
  back,
  addToCard,
  dragImage,
  memberKind,
  focusName,
}: {
  group: FieldGroup
  project: Project
  preview?: FolderRow
  attributes: Attribute[]
  actions: GroupActions
  back: () => void
  addToCard?: () => void
  dragImage?: (event: React.DragEvent<HTMLElement>) => void
  memberKind?: (binding: Binding) => string | undefined
  focusName?: boolean
}) {
  const [name, setName] = useState(group.name)
  const { ref, list, move, row } = useMemberOrder(group, actions)
  useEffect(() => setName(group.name), [group.name])
  const shown = preview ? groupValue(project, group, preview) : undefined
  const commitName = () => {
    if (name.trim() !== group.name && !actions.rename(group.groupId, name)) setName(group.name)
  }
  const type = groupType(project, group)
  return (
    <div className="palette-group-view" aria-label={tr('群組 {0}', group.name)} role="region">
      <div className="palette-group-head">
        <TipIconButton
          label={tr('返回欄位清單')}
          variant="subtle"
          color="gray"
          size={24}
          onClick={back}
        >
          <Icon name="arrow-left" size={14} />
        </TipIconButton>
        <span className="palette-row-icon is-group" aria-hidden>
          <Icon name="layers" size={14} />
        </span>
        <TextInput
          size="xs"
          className="palette-group-name"
          aria-label={tr('群組名稱')}
          value={name}
          maxLength={100}
          data-autofocus={focusName || undefined}
          autoFocus={focusName}
          onChange={(e) => setName(e.currentTarget.value)}
          onBlur={commitName}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitName()
            if (e.key === 'Escape') setName(group.name)
          }}
        />
      </div>
      {addToCard && (
        <Button size="compact-xs" variant="light" mb={4} onClick={addToCard} disabled={!type}>
          {tr('加到卡片')}
        </Button>
      )}
      <ol className="palette-rows" aria-label={tr('群組成員')} {...list}>
        {group.memberIds.map((id, index) => {
          const binding = project.fieldBindings.find((f) => f.attributeId === id)
          if (!binding) return null
          const kind = memberKind?.(binding)
          const isShown = shown?.attributeId === id
          const dragRow = row(id, index, (e) => {
            if (kind) e.dataTransfer.setData('text/plain', kind)
            e.dataTransfer.effectAllowed = 'copyMove'
            dragImage?.(e)
          })
          return (
            <li
              key={id}
              data-attribute-id={id}
              {...dragRow}
              className={
                'palette-item palette-row palette-field palette-member' + dragRow.className
              }
            >
              <div
                className="palette-row-main"
                title={`${binding.alias} · ${fieldSource(id, attributes)}`}
              >
                <span className="palette-row-icon is-glyph" aria-hidden>
                  {purposeGlyph(binding.type)}
                </span>
                <span className="palette-row-text">
                  <span className="palette-field-name">
                    {index + 1}. {binding.alias}
                  </span>
                  {preview ? (
                    <FieldValuePreview value={fieldValue(preview, id)} binding={binding} />
                  ) : (
                    <span className="palette-row-meta">{fieldSource(id, attributes)}</span>
                  )}
                </span>
                {isShown && (
                  <Tooltip label={tr('預覽資料夾顯示這個欄位')}>
                    <span className="palette-member-shown" aria-label={tr('顯示中')}>
                      <Icon name="check" size={12} />
                    </span>
                  </Tooltip>
                )}
              </div>
              <Menu position="bottom-end" withinPortal>
                <Menu.Target>
                  <TipIconButton
                    label={tr('成員操作')}
                    className="palette-row-more"
                    variant="subtle"
                    color="gray"
                    size={24}
                    aria-label={tr('成員操作 {0}', binding.alias)}
                  >
                    <Icon name="more" size={14} />
                  </TipIconButton>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item disabled={index === 0} onClick={() => move(id, index - 1)}>
                    {tr('上移')}
                  </Menu.Item>
                  <Menu.Item
                    disabled={index === group.memberIds.length - 1}
                    onClick={() => move(id, index + 1)}
                  >
                    {tr('下移')}
                  </Menu.Item>
                  <Menu.Item
                    leftSection={<Icon name="close" size={14} />}
                    onClick={() => actions.remove(id)}
                  >
                    {tr('移出群組')}
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
            </li>
          )
        })}
      </ol>
      <ItemMoves
        list={ref}
        order={group.memberIds}
        of={group.groupId}
        selector="[data-move]"
        fades
      />
    </div>
  )
}
