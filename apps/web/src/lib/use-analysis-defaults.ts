'use client';

import { useEffect, useState } from 'react';
import { DEFAULT_PROGRAM_TIMEZONE, defaultAnalysisRange, todayKey, type DayKey, type DayRange } from '@dsa/shared';

/**
 * What an analysis screen opens on: the 1st of the current month to today, in programme time (India).
 *
 * `null` on the first render, then the real value. It is worked out after the page has mounted, not
 * when it is built, because these pages are pre-built ahead of time: a date computed then would be the
 * day the site was last deployed, not the day you open it. Callers wait for it before loading data, so
 * nothing is fetched for the wrong dates first.
 */
export function useAnalysisDefaults(): { today: DayKey; range: DayRange } | null {
  const [value, setValue] = useState<{ today: DayKey; range: DayRange } | null>(null);
  useEffect(() => {
    const now = new Date();
    setValue({ today: todayKey(DEFAULT_PROGRAM_TIMEZONE, now), range: defaultAnalysisRange(now) });
  }, []);
  return value;
}
