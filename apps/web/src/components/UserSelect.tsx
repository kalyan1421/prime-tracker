import { useEffect, useMemo, useState, type FocusEvent, type ReactNode } from 'react';
import { Autocomplete, AutocompleteItem } from '@heroui/react';

export interface UserOption { id: string; name?: string | null; email?: string | null }

/** An entry above the people, e.g. "Unassigned" or "Everyone". */
export interface ExtraOption { key: string; label: string }

const nameOf = (u: UserOption) => u.name || u.email || 'Unnamed';

/**
 * Pick one person by typing part of their name or email (client, 10 Dec 2026: the user
 * dropdowns had grown past a screen, with no way to search). A drop-in for the plain
 * people Select: same `value`/`onChange` shape, any list of users.
 *
 * Filtering is done here rather than by the Autocomplete so the email matches too, while
 * the box itself shows just the name once someone is picked.
 */
export function UserSelect({
  users, value, onChange, label, ariaLabel, placeholder = 'Type a name or email',
  size = 'sm', labelPlacement, className, isDisabled, isRequired, extra = [], description,
  startContent,
}: {
  users: UserOption[];
  value: string | null | undefined;
  onChange: (id: string | null) => void;
  label?: string;
  ariaLabel?: string;
  placeholder?: string;
  size?: 'sm' | 'md' | 'lg';
  labelPlacement?: 'inside' | 'outside' | 'outside-left';
  className?: string;
  isDisabled?: boolean;
  isRequired?: boolean;
  extra?: ExtraOption[];
  description?: ReactNode;
  startContent?: ReactNode;
}) {
  const options = useMemo(
    () => [
      ...extra.map((e) => ({ key: e.key, label: e.label, sub: null as string | null, extra: true })),
      ...users.map((u) => ({ key: u.id, label: nameOf(u), sub: u.name && u.email ? u.email : null, extra: false })),
    ],
    [users, extra],
  );
  const selectedLabel = options.find((o) => o.key === value)?.label ?? '';
  const [input, setInput] = useState(selectedLabel);
  // Follow a value set from outside (a form reset, a default chosen after load).
  useEffect(() => { setInput(selectedLabel); }, [selectedLabel]);

  const q = input.trim().toLowerCase();
  const typing = q !== '' && q !== selectedLabel.toLowerCase();
  const shown = typing
    ? options.filter((o) => o.extra || `${o.label} ${o.sub ?? ''}`.toLowerCase().includes(q))
    : options;

  return (
    <Autocomplete
      size={size}
      label={label}
      aria-label={label ? undefined : ariaLabel ?? 'Person'}
      labelPlacement={labelPlacement}
      placeholder={placeholder}
      className={className}
      isDisabled={isDisabled}
      isRequired={isRequired}
      description={description}
      startContent={startContent}
      items={shown}
      inputValue={input}
      onInputChange={setInput}
      selectedKey={value || null}
      onSelectionChange={(k) => onChange(k == null ? null : String(k))}
      // Focus selects the shown name, so typing starts a new search instead of adding to it.
        inputProps={{ onFocus: (e: FocusEvent<HTMLInputElement>) => e.target.select() }}
        listboxProps={{ emptyContent: 'Nobody matches' }}
    >
      {(o) => (
        <AutocompleteItem key={o.key} textValue={o.label}>
          <span className={o.extra ? 'text-gray-600' : ''}>{o.label}</span>
          {o.sub && <span className="block text-[11px] text-gray-500">{o.sub}</span>}
        </AutocompleteItem>
      )}
    </Autocomplete>
  );
}
