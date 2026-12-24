import { NumberInput, Select, TagsInput, Textarea, TextInput } from '@mantine/core'
import { useState } from 'react'

import { readDate } from '../../shared/fields'
import type { Project } from '../../shared/model'

import { yesNo } from '../editor/fieldTypes'
import { t as tr } from '../i18n'

type FieldBinding = Project['fieldBindings'][number]

export interface EditableField {
  attributeId: string
  type: string
}

const editableTypes = ['boolean', 'enum', 'url', 'date', 'datetime', 'tags', 'number', 'string']
export const isEditableType = (type: string) => editableTypes.includes(type)
// In these Enter belongs to the control itself: it takes the option, or adds the tag.
export const keepsEnter = (type: string) => ['boolean', 'enum', 'tags'].includes(type)

// The entry of a choice list that adds what was typed; no option can have this value.
const ADD = '\u0000add'
const MOST_OPTIONS = 100
const LONGEST_OPTION = 100

// One folder field as an input that matches its type, put in the place of the value in its row (R-726).
export function FolderFieldInput({
  field,
  label,
  value,
  binding,
  disabled,
  onChange,
  onPicked,
  onAddOption,
}: {
  field: EditableField
  label: string
  value: unknown
  binding?: FieldBinding
  disabled: boolean
  onChange: (value: unknown) => void
  // An option was picked from a list, so the row is done.
  onPicked: () => void
  onAddOption: (option: string) => void
}) {
  const [search, setSearch] = useState('')
  const common = { size: 'xs', 'aria-label': label, autoFocus: true, disabled } as const
  if (field.type === 'boolean') {
    return (
      <Select
        {...common}
        placeholder={tr('未填')}
        clearable
        defaultDropdownOpened
        value={value === true ? 'true' : value === false ? 'false' : null}
        data={[
          { value: 'true', label: yesNo(true, binding) },
          { value: 'false', label: yesNo(false, binding) },
        ]}
        onChange={(next) => {
          onChange(next === null ? null : next === 'true')
          onPicked()
        }}
      />
    )
  }
  if (field.type === 'enum') {
    const options = binding?.options ?? []
    const current = typeof value === 'string' ? value : null
    const typed = search.trim()
    const addable =
      !!binding &&
      !!typed &&
      typed !== current &&
      typed.length <= LONGEST_OPTION &&
      options.length < MOST_OPTIONS &&
      !options.includes(typed)
    return (
      <Select
        {...common}
        placeholder={binding ? tr('選擇或輸入新選項') : tr('未填')}
        clearable
        searchable
        defaultDropdownOpened
        value={current}
        data={[
          ...options.map((option) => ({ value: option, label: option })),
          ...(current !== null && !options.includes(current)
            ? [{ value: current, label: current, disabled: true }]
            : []),
          ...(addable ? [{ value: ADD, label: tr('新增「{0}」，所有資料夾共用', typed) }] : []),
        ]}
        // Opened with a value, the list shows every option; typing narrows it.
        filter={({ options: items, search: text }) =>
          !text.trim() || text === current
            ? items
            : items.filter(
                (item) =>
                  'value' in item &&
                  (item.value === ADD ||
                    item.label.toLowerCase().includes(text.trim().toLowerCase()))
              )
        }
        onSearchChange={setSearch}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(next) => {
          if (next === ADD) onAddOption(typed)
          else onChange(next)
          onPicked()
        }}
      />
    )
  }
  if (field.type === 'tags') {
    return (
      <TagsInput
        {...common}
        placeholder={tr('以逗號分隔多個標籤')}
        value={Array.isArray(value) ? (value as string[]) : []}
        onChange={onChange}
        splitChars={[',', '，']}
      />
    )
  }
  if (field.type === 'number') {
    return (
      <NumberInput
        {...common}
        value={typeof value === 'number' ? value : ''}
        onChange={(next) => onChange(next)}
      />
    )
  }
  if (field.type === 'datetime') {
    return (
      <TextInput
        {...common}
        type="datetime-local"
        value={readDate(value, 'datetime')?.replace(/^(\d{4}-\d{2}-\d{2})$/, '$1T00:00') ?? ''}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    )
  }
  if (field.type === 'url' || field.type === 'date') {
    return (
      <TextInput
        {...common}
        type={field.type}
        // Text kept from before the field was a date shows as the date it reads as (R-240).
        value={field.type === 'date' ? (readDate(value, 'date') ?? '') : String(value ?? '')}
        onChange={(event) => onChange(event.currentTarget.value || null)}
      />
    )
  }
  return (
    <Textarea
      {...common}
      placeholder={tr('尚未填寫')}
      autosize
      minRows={1}
      value={String(value ?? '')}
      onFocus={(event) => {
        const end = event.currentTarget.value.length
        event.currentTarget.setSelectionRange(end, end)
      }}
      onChange={(event) => onChange(event.currentTarget.value)}
    />
  )
}
