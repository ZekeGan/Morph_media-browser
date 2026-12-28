import { TextInput } from '@mantine/core'
import { useEffect, useRef, useState } from 'react'

// R-771: the name of a field or group in its details, renamed in place: a click turns it into a box; Enter or
// leaving the box saves, Escape keeps the old name.
export function NameEditor({
  name,
  editLabel,
  inputLabel,
  disabled,
  problem,
  save,
}: {
  name: string
  // What the name's button and the box are called.
  editLabel: string
  inputLabel: string
  disabled?: boolean
  // Why the typed name cannot be used ('' when it can).
  problem: (next: string) => string
  save: (next: string) => void
}) {
  const [typed, setTyped] = useState<string>()
  const editing = typed !== undefined
  const box = useRef<HTMLInputElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  // Only the keyboard goes back to the name; leaving the box has already taken the focus elsewhere.
  const returning = useRef(false)
  useEffect(() => {
    if (editing) box.current?.select()
    else if (returning.current) button.current?.focus()
    returning.current = false
  }, [editing])
  const changed = editing && typed.trim() !== name
  const refusal = changed ? problem(typed) : ''
  const commit = () => {
    if (changed && !refusal) save(typed.trim())
  }
  const close = () => {
    returning.current = true
    setTyped(undefined)
  }
  if (!editing) {
    return (
      <h3 aria-label={name}>
        <button
          ref={button}
          type="button"
          className="field-name-button"
          aria-label={editLabel}
          disabled={disabled}
          onClick={() => setTyped(name)}
        >
          {name}
        </button>
      </h3>
    )
  }
  return (
    <TextInput
      ref={box}
      size="sm"
      flex={1}
      autoFocus
      aria-label={inputLabel}
      value={typed}
      maxLength={100}
      error={refusal || undefined}
      // Escape belongs to the box, not to the window around it.
      data-mantine-stop-propagation="true"
      onChange={(event) => setTyped(event.currentTarget.value)}
      onBlur={() => {
        commit()
        // Ctrl+S leaves the box and comes straight back to it (R-716); it stays open then.
        queueMicrotask(() => {
          if (document.activeElement !== box.current) setTyped(undefined)
        })
      }}
      onKeyDown={(event) => {
        // An input method uses these keys for its own list.
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter') {
          event.preventDefault()
          if (refusal) return
          commit()
          close()
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          close()
        }
      }}
    />
  )
}
