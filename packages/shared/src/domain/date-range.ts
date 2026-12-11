/**
 * The date ranges the analysis screens open on, and the quick buttons beside the date boxes.
 *
 * Campus Analysis, Attempts Analysis and the Daily Report all open on **the 1st of the current month
 * to today**, so a mentor lands on the month they are working in instead of retyping dates. Every
 * range is worked out from "today" in the programme's time zone (India), never the server's or the
 * browser's: before 05:30 IST the UTC date is still yesterday, and a range built from it would
 * quietly show one day too few.
 *
 * Pure and dependency-free like the rest of this package, so the rules are tested without a browser.
 */

import {
  DEFAULT_PROGRAM_TIMEZONE,
  addDays,
  startOfMonth,
  startOfWeek,
  todayKey,
  type DayKey,
} from './time';

export interface DayRange {
  /** First day, inclusive. */
  from: DayKey;
  /** Last day, inclusive. */
  to: DayKey;
}

export type DateRangePreset = 'THIS_MONTH' | 'LAST_MONTH' | 'THIS_WEEK' | 'LAST_5_DAYS' | 'LAST_7_DAYS';

/** The order and wording of the buttons, in one place so every screen shows the same ones. */
export const DATE_RANGE_PRESETS: readonly { preset: DateRangePreset; label: string }[] = [
  { preset: 'THIS_MONTH', label: 'This month' },
  { preset: 'LAST_MONTH', label: 'Last month' },
  { preset: 'THIS_WEEK', label: 'This week' },
  { preset: 'LAST_5_DAYS', label: 'Last 5 days' },
  { preset: 'LAST_7_DAYS', label: 'Last 7 days' },
];

/**
 * The range a preset stands for, given today's date.
 *
 *  * `THIS_MONTH`: the 1st of this month to today (not to the month's end: the days still ahead
 *    would only add empty columns).
 *  * `LAST_MONTH`: the whole of the previous calendar month.
 *  * `THIS_WEEK`: Monday of this week to today (the same Monday-to-Sunday week the other screens use).
 *  * `LAST_N_DAYS`: the N days ending today, today included.
 */
export function dateRangeFor(preset: DateRangePreset, today: DayKey): DayRange {
  switch (preset) {
    case 'THIS_MONTH':
      return { from: startOfMonth(today), to: today };
    case 'LAST_MONTH': {
      const lastDayOfPrevious = addDays(startOfMonth(today), -1);
      return { from: startOfMonth(lastDayOfPrevious), to: lastDayOfPrevious };
    }
    case 'THIS_WEEK':
      return { from: startOfWeek(today), to: today };
    case 'LAST_5_DAYS':
      return { from: addDays(today, -4), to: today };
    case 'LAST_7_DAYS':
      return { from: addDays(today, -6), to: today };
  }
}

/** What an analysis screen opens on: the 1st of the current month to today, in programme time. */
export function defaultAnalysisRange(now: Date = new Date(), timeZone: string = DEFAULT_PROGRAM_TIMEZONE): DayRange {
  return dateRangeFor('THIS_MONTH', todayKey(timeZone, now));
}

/** Which preset, if any, a range currently equals: used to show the active button. */
export function matchingPreset(range: DayRange, today: DayKey): DateRangePreset | null {
  for (const { preset } of DATE_RANGE_PRESETS) {
    const r = dateRangeFor(preset, today);
    if (r.from === range.from && r.to === range.to) return preset;
  }
  return null;
}
