import { forwardRef, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

// The controls every website screen shares, in the tracker's own colours and
// type (the design system in index.css). A change to one belongs here, not on
// the page that needed it.

export const focusRing =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500'

const BUTTON_BASE =
  'inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50'

const BUTTON_SIZES = {
  // 44px — the touch-target floor.
  md: 'min-h-11 px-4 text-sm sm:min-h-10',
  // For dense rows inside a card, where a 44px control would outweigh the
  // content it acts on. Still 36px, never a bare text link.
  sm: 'min-h-9 px-3 text-xs',
}

const BUTTON_VARIANTS = {
  primary: 'bg-blue-600 text-white hover:bg-blue-700',
  secondary: 'border border-gray-300 text-gray-900 hover:border-gray-400 hover:bg-gray-50 bg-white',
  ghost: 'text-gray-600 hover:bg-gray-50 hover:text-gray-900',
  danger: 'bg-red-600 text-white hover:bg-red-700',
  'danger-ghost': 'text-red-700 hover:bg-red-50 hover:text-red-700',
}

/**
 * One button for the whole admin. `to` renders a router Link, `href` a plain
 * anchor, anything else a <button> — so an action that navigates and one that
 * submits look identical, which is the point.
 */
export const Button = forwardRef(function Button(
  { variant = 'secondary', size = 'md', icon: Icon, to, href, className = '', children, ...rest },
  ref,
) {
  const cls = `${BUTTON_BASE} ${BUTTON_SIZES[size]} ${BUTTON_VARIANTS[variant]} ${focusRing} ${className}`
  const content = (
    <>
      {Icon && <Icon className={size === 'sm' ? 'size-3.5' : 'size-4'} aria-hidden />}
      {children}
    </>
  )
  if (to) {
    return (
      <Link to={to} className={cls} {...rest}>
        {content}
      </Link>
    )
  }
  if (href) {
    return (
      <a href={href} className={cls} {...rest}>
        {content}
      </a>
    )
  }
  return (
    <button ref={ref} type="button" className={cls} {...rest}>
      {content}
    </button>
  )
})

/** Icon-only control. `label` is required — it is the only name the control has. */
export function IconButton({ icon: Icon, label, size = 'md', href, className = '', ...rest }) {
  const cls = `inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full text-gray-600 transition-colors hover:bg-gray-100 hover:text-gray-900 disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent ${
    size === 'sm' ? 'size-9' : 'size-11'
  } ${focusRing} ${className}`
  const icon = <Icon className="size-4" aria-hidden />
  if (href) {
    return (
      <a href={href} aria-label={label} title={label} className={cls} {...rest}>
        {icon}
      </a>
    )
  }
  return (
    <button type="button" aria-label={label} title={label} className={cls} {...rest}>
      {icon}
    </button>
  )
}

const BADGE_TONES = {
  neutral: 'bg-gray-100 text-gray-600',
  accent: 'bg-blue-50 text-blue-600',
  ember: 'bg-amber-50 text-amber-700',
  success: 'bg-green-50 text-green-700',
  danger: 'bg-red-50 text-red-700',
}

export function Badge({ tone = 'neutral', dot = false, children, className = '' }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium leading-none ${BADGE_TONES[tone]} ${className}`}
    >
      {dot && <span className="size-1.5 rounded-full bg-current" aria-hidden />}
      {children}
    </span>
  )
}

/**
 * Live / Draft, always spelled out. Draft used to be shown and Live wasn't, so
 * "published" was something an editor had to infer from a badge being absent.
 */
export function StatusPill({ live }) {
  return live ? (
    <Badge tone="success" dot>
      Live
    </Badge>
  ) : (
    <Badge tone="neutral" dot>
      Draft
    </Badge>
  )
}

export function Card({ as: Tag = 'div', className = '', children, ...rest }) {
  return (
    <Tag className={`rounded-xl border border-gray-200 bg-white ${className}`} {...rest}>
      {children}
    </Tag>
  )
}

/** Page title row. Wraps rather than squeezes, so actions drop under the title on a phone. */
export function PageHeader({ title, description, actions, children }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <div className="min-w-0">
        {children}
        <h1 className="text-xl font-bold text-gray-900 sm:text-2xl">{title}</h1>
        {description && <p className="mt-1 max-w-prose text-sm text-gray-500">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

export function Alert({ children, action }) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
    >
      <p className="min-w-0">{children}</p>
      {action}
    </div>
  )
}

export function EmptyState({ icon: Icon, title, children, action }) {
  return (
    <Card className="flex flex-col items-center px-6 py-14 text-center">
      {Icon && (
        <span className="grid size-12 place-items-center rounded-full bg-gray-50 text-gray-500">
          <Icon className="size-6" aria-hidden />
        </span>
      )}
      <p className="mt-4 text-sm font-semibold text-gray-900">{title}</p>
      {children && <p className="mt-1 max-w-sm text-sm text-gray-500">{children}</p>}
      {action && <div className="mt-6">{action}</div>}
    </Card>
  )
}

export function Skeleton({ className = '' }) {
  return <div aria-hidden className={`rounded-xl bg-gray-200/60 motion-safe:animate-pulse ${className}`} />
}

/**
 * Search box for a list page. 16px text on phones — anything smaller makes
 * iOS zoom the page on focus.
 */
export function SearchInput({ value, onChange, placeholder = 'Search', label = 'Search', icon: Icon }) {
  return (
    <label className="relative block w-full sm:w-72">
      <span className="sr-only">{label}</span>
      {Icon && (
        <Icon className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-gray-500" aria-hidden />
      )}
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`min-h-11 w-full rounded-lg border sm:min-h-10 border-gray-300 bg-white pr-4 text-sm text-gray-900 outline-none transition-colors placeholder:text-gray-500 hover:border-gray-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 ${
          Icon ? 'pl-10' : 'pl-4'
        }`}
      />
    </label>
  )
}

/**
 * Two-step destructive action drawn by the page itself.
 *
 * Never `window.confirm`: browsers offer "prevent this page from creating more
 * dialogs" after a couple of prompts, and once that is ticked `confirm()`
 * returns false forever without showing anything — the Delete button then does
 * nothing, silently, for the rest of the tab's life. That shipped once on the
 * Properties list (see the note there).
 *
 * The confirmation also lands on the row it is about, rather than in a system
 * alert that doesn't say which one it means.
 */
export function ConfirmButton({
  onConfirm,
  label = 'Delete',
  prompt = 'Delete permanently?',
  confirmLabel = 'Yes, delete',
  busyLabel = 'Deleting…',
  icon,
  size = 'sm',
  // Locked rather than hidden, with `title` saying why — a missing Delete
  // reads as a bug, a greyed one with a reason reads as a rule.
  disabled = false,
  title,
  // The trigger's accessible name when its visible label is generic — a list
  // of "Remove" buttons needs to say which row each one removes.
  ariaLabel,
}) {
  const [armed, setArmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const confirmRef = useRef(null)
  const triggerRef = useRef(null)
  const wasArmed = useRef(false)

  // Focus follows the swap both ways: onto "Yes, delete" when armed, and back
  // to the trigger on cancel — otherwise the button holding focus unmounts and
  // a keyboard user is dropped at the top of the document.
  useEffect(() => {
    if (armed) confirmRef.current?.focus()
    else if (wasArmed.current) triggerRef.current?.focus()
    wasArmed.current = armed
  }, [armed])

  const confirm = async () => {
    setBusy(true)
    try {
      await onConfirm()
      setArmed(false)
    } finally {
      setBusy(false)
    }
  }

  if (!armed) {
    return (
      <Button
        ref={triggerRef}
        variant="danger-ghost"
        size={size}
        icon={icon}
        onClick={() => setArmed(true)}
        disabled={disabled}
        title={title}
        aria-label={ariaLabel}
        className="disabled:cursor-not-allowed disabled:opacity-40"
      >
        {label}
      </Button>
    )
  }

  return (
    <span
      className="inline-flex flex-wrap items-center gap-2"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) setArmed(false)
      }}
    >
      <span className="text-xs text-gray-600">{prompt}</span>
      <Button ref={confirmRef} variant="danger" size={size} onClick={confirm} disabled={busy || disabled}>
        {busy ? busyLabel : confirmLabel}
      </Button>
      <Button variant="ghost" size={size} onClick={() => setArmed(false)} disabled={busy}>
        Cancel
      </Button>
    </span>
  )
}
