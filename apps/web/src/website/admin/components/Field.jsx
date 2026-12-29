import { useState } from 'react'
import { FiChevronDown as CaretDown } from 'react-icons/fi'

// Shared by every text control. 16px on phones because anything smaller makes
// iOS zoom the page on focus; 14px from `sm` up, where the denser form reads
// better. min-h-11 is the 44px touch floor. The focus state is a ring as well
// as a border change — a 1px border shift on its own was the only sign of
// focus, and easy to lose on a long form.
export const inputClass =
  'min-h-11 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none transition-colors placeholder:text-gray-500 hover:border-gray-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20'

const labelClass = 'text-xs font-medium text-gray-700'

/** Helper copy under a field. Lives with the field, so it can't drift off it. */
function Hint({ children }) {
  if (!children) return null
  return <span className="text-xs leading-relaxed text-gray-500">{children}</span>
}

// A field another system owns (see UnitFields): readable, visibly not editable.
const disabledClass = 'disabled:cursor-not-allowed disabled:bg-gray-50 disabled:text-gray-500 disabled:hover:border-gray-300'

export function TextField({ label, value, onChange, type = 'text', placeholder, required, hint, list, disabled }) {
  return (
    <label className="flex flex-col gap-1.5">
      {label && <span className={labelClass}>{label}</span>}
      <input
        type={type}
        value={value ?? ''}
        onChange={(e) => onChange(type === 'number' ? Number(e.target.value) : e.target.value)}
        placeholder={placeholder}
        required={required}
        list={list}
        disabled={disabled}
        className={`${inputClass} ${disabledClass}`}
      />
      <Hint>{hint}</Hint>
    </label>
  )
}

/**
 * A figure that may be unset. `type="number"` turns an empty box into 0,
 * which on a listing would publish "$0" as a price; this keeps empty as
 * null. Accepts what people paste — "$1,145,018", "5.5%" — and stores the
 * number alone. `prefix` / `suffix` are shown, never stored.
 */
export function NumberField({ label, value, onChange, prefix, suffix, hint, placeholder }) {
  // What the box shows while it has focus. Held apart from `value` so a
  // half-typed "5." or "1,1" survives the round trip through a number.
  const [draft, setDraft] = useState(null)
  return (
    <label className="flex flex-col gap-1.5">
      {label && <span className={labelClass}>{label}</span>}
      <span className="relative flex items-center">
        {prefix && <span className="pointer-events-none absolute left-3 text-sm text-gray-500">{prefix}</span>}
        <input
          type="text"
          inputMode="decimal"
          value={draft ?? (value ?? '')}
          placeholder={placeholder}
          onChange={(e) => {
            setDraft(e.target.value)
            const raw = e.target.value.replace(/[^\d.-]/g, '')
            if (raw === '' || raw === '-' || raw === '.') return onChange(null)
            const n = Number(raw)
            if (Number.isFinite(n)) onChange(n)
          }}
          onBlur={() => setDraft(null)}
          className={`${inputClass} tabular-nums ${prefix ? 'pl-7' : ''} ${suffix ? 'pr-14' : ''}`}
        />
        {suffix && <span className="pointer-events-none absolute right-3 text-sm text-gray-500">{suffix}</span>}
      </span>
      <Hint>{hint}</Hint>
    </label>
  )
}

export function TextAreaField({ label, value, onChange, rows = 3, placeholder, hint }) {
  return (
    <label className="flex flex-col gap-1.5">
      {label && <span className={labelClass}>{label}</span>}
      {/* resize-y: an editor writing a long body can pull the box taller
          rather than scrolling a 3-line window. */}
      <textarea
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        rows={rows}
        placeholder={placeholder}
        className={`${inputClass} resize-y leading-relaxed`}
      />
      <Hint>{hint}</Hint>
    </label>
  )
}

export function SelectField({ label, value, onChange, options, hint, disabled }) {
  const normalized = options.map((o) => (typeof o === 'string' ? { value: o, label: o } : o))
  return (
    <label className="flex flex-col gap-1.5">
      {label && <span className={labelClass}>{label}</span>}
      <select
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        className={`${inputClass} ${disabledClass} cursor-pointer`}
      >
        {normalized.map((o) => (
          <option key={o.value} value={o.value} className="bg-white">
            {o.label}
          </option>
        ))}
      </select>
      <Hint>{hint}</Hint>
    </label>
  )
}

export function CheckboxField({ label, value, onChange, hint, disabled }) {
  return (
    <label className={`flex min-h-11 items-start gap-3 py-1 ${disabled ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
      <input
        type="checkbox"
        disabled={disabled}
        checked={Boolean(value)}
        onChange={(e) => onChange(e.target.checked)}
        // accent-color rather than a hand-built control: the native box already
        // carries the focus ring, the keyboard behaviour and the indeterminate
        // state, and a div pretending to be a checkbox has to reimplement all
        // three to end up somewhere worse.
        className="mt-0.5 size-5 shrink-0 cursor-pointer accent-blue-600 disabled:cursor-not-allowed disabled:opacity-50"
      />
      <span className="flex flex-col gap-0.5">
        <span className={labelClass}>{label}</span>
        {hint && <span className="text-xs leading-relaxed text-gray-500">{hint}</span>}
      </span>
    </label>
  )
}

// A native <details> disclosure rather than a hand-built accordion: the
// browser owns the open/closed state, keyboard toggling, and the semantics —
// nothing here has to reimplement any of that. `defaultOpen` only sets the
// *initial* state (native `open` is uncontrolled), so a caller can collapse
// a rarely-touched section without any of this component's ~100 other call
// sites changing behaviour.
//
// `open` + `onToggle` opt into a controlled mode instead, for the one caller
// that needs the state to outlive the element: PropertyEditPage unmounts whole
// tab panels, and an uncontrolled <details> comes back at `defaultOpen` every
// time, so a section an editor collapsed reopened itself on the next tab
// switch. Pass both or neither — with `open` set and nothing listening to
// `onToggle`, a user's click changes the DOM without changing the prop, and
// React leaves the two disagreeing.
export function Section({ title, description, children, defaultOpen = true, open, onToggle, id }) {
  const controlled = open !== undefined

  return (
    <details
      id={id}
      open={controlled ? open : defaultOpen}
      onToggle={onToggle ? (e) => onToggle(e.currentTarget.open) : undefined}
      className="group scroll-mt-40 rounded-xl border border-gray-200 bg-white"
    >
      <summary className="flex cursor-pointer list-none items-start justify-between gap-4 rounded-xl px-4 py-3.5 transition-colors hover:bg-gray-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 [&::-webkit-details-marker]:hidden">
        <div>
          <span className="text-sm font-semibold text-gray-900">{title}</span>
          {description && <p className="mt-1 max-w-prose text-sm text-gray-500">{description}</p>}
        </div>
        <CaretDown
          className="mt-1 size-4 shrink-0 text-gray-500 transition-transform duration-200 group-open:rotate-180"
        />
      </summary>
      <div className="flex flex-col gap-4 px-4 pb-4">{children}</div>
    </details>
  )
}
