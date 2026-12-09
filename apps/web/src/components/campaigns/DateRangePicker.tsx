import { Input, Select, SelectItem } from '@heroui/react';
import { addDays, centralToday, startOfMonth } from '../../utils/centralTime';

export type RangePreset = 'month' | '7' | '30' | '90' | 'custom';
export type DateRange = { preset: RangePreset; from: string; to: string };

const PRESETS: { key: RangePreset; label: string }[] = [
  { key: 'month', label: 'This month' },
  { key: '7', label: 'Last 7 days' },
  { key: '30', label: 'Last 30 days' },
  { key: '90', label: 'Last 90 days' },
  { key: 'custom', label: 'Custom' },
];

/** The range a preset means today (Central time). */
export function rangeFor(preset: RangePreset, current?: DateRange): DateRange {
  const today = centralToday();
  switch (preset) {
    case '7': return { preset, from: addDays(today, -6), to: today };
    case '30': return { preset, from: addDays(today, -29), to: today };
    case '90': return { preset, from: addDays(today, -89), to: today };
    case 'custom': return { preset, from: current?.from ?? startOfMonth(today), to: current?.to ?? today };
    default: return { preset: 'month', from: startOfMonth(today), to: today };
  }
}

export function defaultRange(): DateRange {
  return rangeFor('month');
}

export default function DateRangePicker({ value, onChange, label = 'Period', hideLabel = false }: {
  value: DateRange;
  onChange: (r: DateRange) => void;
  label?: string;
  /** Inside a card header the title already says what this is: keep the label for screen readers only. */
  hideLabel?: boolean;
}) {
  const today = centralToday();
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Select
        size="sm"
        label={hideLabel ? undefined : label}
        aria-label={label}
        labelPlacement="outside"
        className="w-40"
        selectedKeys={new Set([value.preset])}
        disallowEmptySelection
        onSelectionChange={(keys) => {
          const k = Array.from(keys)[0] as RangePreset | undefined;
          if (k) onChange(rangeFor(k, value));
        }}
      >
        {PRESETS.map((p) => <SelectItem key={p.key}>{p.label}</SelectItem>)}
      </Select>
      {value.preset === 'custom' && (
        <>
          <Input
            size="sm" type="date" label="From" labelPlacement="outside" className="w-40"
            value={value.from} max={value.to}
            onValueChange={(v) => v && onChange({ ...value, from: v > value.to ? value.to : v })}
          />
          <Input
            size="sm" type="date" label="To" labelPlacement="outside" className="w-40"
            value={value.to} min={value.from} max={today}
            onValueChange={(v) => v && onChange({ ...value, to: v > today ? today : v < value.from ? value.from : v })}
          />
        </>
      )}
    </div>
  );
}
