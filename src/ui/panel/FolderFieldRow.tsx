import { type KeyboardEvent, type ReactNode, useEffect, useRef } from 'react'

import { isFilled } from '../../shared/cells'
import { readDate } from '../../shared/fields'
import type { Project } from '../../shared/model'

import { yesNo } from '../editor/fieldTypes'
import { t as tr } from '../i18n'
import {
  type EditableField,
  FolderFieldInput,
  isEditableType,
  keepsEnter,
} from './FolderFieldInput'

type FieldBinding = Project['fieldBindings'][number]

// A field's value as it is read in a row.
export function FieldValueText({
  type,
  value,
  binding,
}: {
  type: string
  value: unknown
  binding?: FieldBinding
}) {
  if (!isFilled(value)) return <span className="field-row-value is-empty">{tr('未填')}</span>
  if (Array.isArray(value)) {
    return (
      <span className="field-row-value field-row-tags">
        {value.map((tag, index) => (
          <span key={index}>{String(tag)}</span>
        ))}
      </span>
    )
  }
  const text =
    typeof value === 'boolean'
      ? yesNo(value, binding)
      : type === 'date' || type === 'datetime'
        ? (readDate(value, type)?.replace('T', ' ') ?? String(value))
        : String(value)
  return <span className="field-row-value">{text}</span>
}

// One field of the folder settings, "name | value": pressing it puts the input in the place of the value (R-726).
export function FolderFieldRow({
  field,
  label,
  shortLabel = label,
  value,
  binding,
  note,
  changed,
  editing,
  disabled,
  tools,
  onEdit,
  onDone,
  onCancel,
  onChange,
  onAddOption,
}: {
  field: EditableField
  label: string
  // Inside a website's card its name is not repeated.
  shortLabel?: string
  value: unknown
  binding?: FieldBinding
  // Shown under the input.
  note?: string
  changed: boolean
  editing: boolean
  disabled: boolean
  tools?: ReactNode
  onEdit: () => void
  onDone: () => void
  // Back to the value the row was opened with.
  onCancel: () => void
  onChange: (value: unknown) => void
  onAddOption: (option: string) => void
}) {
  const row = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  // Closed from the keyboard or by picking an option: the focus goes back to the row.
  const refocus = useRef(false)
  const pressing = useRef(false)
  const done = useRef(onDone)
  done.current = onDone

  useEffect(() => {
    if (editing) {
      refocus.current = false
      return
    }
    if (refocus.current) trigger.current?.focus()
    refocus.current = false
  }, [editing])

  // Pressing elsewhere closes the row once the press is over, so what was pressed does not move away from the pointer.
  useEffect(() => {
    if (!editing) return
    const down = () => {
      pressing.current = true
    }
    const up = () => {
      pressing.current = false
      setTimeout(() => {
        if (row.current && !row.current.contains(document.activeElement)) done.current()
      })
    }
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', up, true)
    return () => {
      pressing.current = false
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', up, true)
    }
  }, [editing])

  const close = (action: () => void) => {
    refocus.current = true
    action()
  }
  const keys = (event: KeyboardEvent) => {
    // Enter and Escape of an input method choose or drop its text.
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close(onCancel)
    } else if (event.key === 'Enter' && !event.shiftKey && !keepsEnter(field.type)) {
      event.preventDefault()
      close(onDone)
    }
  }

  return (
    <div ref={row} className="field-row" data-editing={editing || undefined}>
      {editing ? (
        <div
          className="field-row-main"
          onKeyDown={keys}
          onBlur={(event) => {
            if (pressing.current || !document.hasFocus()) return
            if (!event.currentTarget.contains(event.relatedTarget)) onDone()
          }}
        >
          <span className="field-row-label" title={label}>
            {shortLabel}
          </span>
          <div className="field-row-input">
            <FolderFieldInput
              field={field}
              label={label}
              value={value}
              binding={binding}
              disabled={disabled}
              onChange={onChange}
              onPicked={() => close(onDone)}
              onAddOption={onAddOption}
            />
            {note && <small>{note}</small>}
          </div>
        </div>
      ) : (
        <button
          ref={trigger}
          type="button"
          className="field-row-main"
          aria-label={tr('編輯 {0}', label)}
          title={isEditableType(field.type) ? undefined : tr('這種欄位目前無法編輯')}
          disabled={disabled || !isEditableType(field.type)}
          onClick={onEdit}
        >
          <span className="field-row-label" title={label}>
            {shortLabel}
          </span>
          <FieldValueText type={field.type} value={value} binding={binding} />
        </button>
      )}
      {(changed || tools) && (
        <span className="field-row-tools">
          {changed && <span className="tab-dirty-dot" role="img" aria-label={tr('未保存')} />}
          {tools}
        </span>
      )}
    </div>
  )
}
