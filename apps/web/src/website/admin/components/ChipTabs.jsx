import { useRef } from 'react'
import { FiPlus as Plus } from 'react-icons/fi'
import { focusRing } from './ui'

// One chip per item, each a real ARIA tab: arrow keys move between them, the
// selected one is the only one in the tab order. Used for the buildings of a
// property and the units of a building, so each can be edited on its own
// instead of scrolling a page that holds all of them at once.
//
// `item.tags` is an array of { text, tone } rendered inside the chip:
// tone 'three-d' (the 3D tag), 'warn' (needs details), 'status-<value>'.
const TONES = {
  'three-d': 'bg-blue-50 text-blue-600',
  'no-three-d': 'border border-gray-300 text-gray-500',
  warn: 'bg-amber-50 text-amber-700',
  ok: 'bg-green-50 text-green-700',
  'status-available': 'bg-green-50 text-green-700',
  'status-leased': 'bg-sky-50 text-sky-700',
  'status-sold': 'bg-red-50 text-red-700',
  'status-for-sale-with-tenant': 'bg-purple-50 text-purple-700',
  'status-under-contract': 'bg-orange-50 text-orange-700',
  'status-coming-soon': 'bg-yellow-50 text-yellow-700',
  neutral: 'bg-gray-100 text-gray-600',
}

export function ChipTag({ tone = 'neutral', children }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-1 text-[11px] font-medium leading-none ${TONES[tone] ?? TONES.neutral}`}
    >
      {children}
    </span>
  )
}

export default function ChipTabs({ label, items, selected, onSelect, onAdd, addLabel, idPrefix }) {
  const refs = useRef([])

  const onKeyDown = (event, i) => {
    const last = items.length - 1
    let next = null
    if (event.key === 'ArrowRight') next = i === last ? 0 : i + 1
    else if (event.key === 'ArrowLeft') next = i === 0 ? last : i - 1
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = last
    if (next === null) return
    event.preventDefault()
    onSelect(next)
    refs.current[next]?.focus()
  }

  return (
    <div role="tablist" aria-label={label} className="flex flex-wrap items-stretch gap-2">
      {items.map((item, i) => {
        const active = i === selected
        return (
          <button
            key={i}
            ref={(el) => (refs.current[i] = el)}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${i}`}
            aria-selected={active}
            aria-controls={`${idPrefix}-panel`}
            tabIndex={active ? 0 : -1}
            onClick={() => onSelect(i)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={`flex min-h-11 cursor-pointer flex-col items-start justify-center gap-1 rounded-xl border px-4 py-2 text-left transition-colors ${focusRing} ${
              active
                ? 'border-blue-500 bg-blue-50 text-gray-900'
                : 'border-gray-300 bg-white text-gray-600 hover:border-gray-400 hover:bg-gray-50'
            }`}
          >
            <span className="text-sm font-medium">{item.title}</span>
            {item.tags?.length > 0 && (
              <span className="flex flex-wrap gap-1">
                {item.tags.map((tag) => (
                  <ChipTag key={tag.text} tone={tag.tone}>
                    {tag.text}
                  </ChipTag>
                ))}
              </span>
            )}
          </button>
        )
      })}
      {onAdd && (
        <button
          type="button"
          onClick={onAdd}
          className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-dashed border-gray-300 px-4 text-xs font-medium text-gray-600 hover:border-blue-500 hover:text-blue-600 ${focusRing}`}
        >
          <Plus className="size-3.5" aria-hidden />
          {addLabel}
        </button>
      )}
    </div>
  )
}
