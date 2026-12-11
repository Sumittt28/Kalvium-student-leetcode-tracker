'use client';

import { DATE_RANGE_PRESETS, dateRangeFor, matchingPreset, type DayKey, type DayRange } from '@dsa/shared';

/**
 * The quick date buttons beside the date boxes: This month, Last month, This week, Last 5 days, Last 7
 * days. The same row on every analysis screen, and the one that matches the current dates is shown as
 * active, so it is obvious that the screen opened on "This month".
 */
export function DatePresets({
  today,
  from,
  to,
  onPick,
}: {
  /** Today in programme time; `null` until known (the buttons then wait). */
  today: DayKey | null;
  from: string;
  to: string;
  onPick: (range: DayRange) => void;
}) {
  const active = today ? matchingPreset({ from, to }, today) : null;
  return (
    <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Quick date ranges">
      {DATE_RANGE_PRESETS.map(({ preset, label }) => (
        <button
          key={preset}
          type="button"
          disabled={!today}
          aria-pressed={active === preset}
          onClick={() => today && onPick(dateRangeFor(preset, today))}
          className={`rounded border px-2 py-1.5 text-xs transition ${
            active === preset
              ? 'border-[var(--color-brand)] bg-[var(--color-brand-soft)] font-medium text-[var(--color-brand)]'
              : 'border-[var(--color-border)] hover:bg-[var(--color-surface-sunken)]'
          } disabled:opacity-50`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
