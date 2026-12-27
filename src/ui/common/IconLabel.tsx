import { Tooltip } from '@mantine/core'
import { useEffect, useRef, useState } from 'react'

import { Icon, type IconName } from './icons'

interface IconSegmentProps {
  icon: IconName
  text: string
  size: number
  tip: string
}

function IconSegment({ icon, text, size, tip }: IconSegmentProps) {
  const segment = useRef<HTMLSpanElement>(null)
  const [isTabbedTo, setTabbedTo] = useState(false)

  // R-749: the focus lands on the radio beside this span, so the tooltip would never see the keyboard.
  useEffect(() => {
    const radioLabel = segment.current?.closest('label')
    const radio = radioLabel?.control
    if (!radioLabel || !radio) return
    const show = () => setTabbedTo(radio.matches(':focus-visible'))
    const hide = () => setTabbedTo(false)
    radio.addEventListener('focus', show)
    radio.addEventListener('blur', hide)
    radioLabel.addEventListener('pointerdown', hide)
    return () => {
      radio.removeEventListener('focus', show)
      radio.removeEventListener('blur', hide)
      radioLabel.removeEventListener('pointerdown', hide)
    }
  }, [])

  return (
    <Tooltip label={tip} opened={isTabbedTo ? true : undefined} withArrow>
      <span ref={segment} className="icon-seg">
        <Icon name={icon} size={size} />
        <span className="seg-text">{text}</span>
      </span>
    </Tooltip>
  )
}

// Label for an icon-only segment: the icon is what shows, the name appears as a tooltip and stays in the page
// (visually hidden) so screen readers and keyboard users still get it.
export function iconLabel(icon: IconName, text: string, size = 16, tip = text) {
  return <IconSegment icon={icon} text={text} size={size} tip={tip} />
}
