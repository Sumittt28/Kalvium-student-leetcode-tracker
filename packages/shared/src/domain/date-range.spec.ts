import { describe, expect, it } from 'vitest';

import { DATE_RANGE_PRESETS, dateRangeFor, defaultAnalysisRange, matchingPreset } from './date-range';

describe('dateRangeFor', () => {
  it('THIS_MONTH is the 1st of the month to today, not to the month end', () => {
    expect(dateRangeFor('THIS_MONTH', '2026-12-11')).toEqual({ from: '2026-12-01', to: '2026-12-11' });
    expect(dateRangeFor('THIS_MONTH', '2026-12-31')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  });

  it('THIS_MONTH on the 1st is that single day', () => {
    expect(dateRangeFor('THIS_MONTH', '2027-01-01')).toEqual({ from: '2027-01-01', to: '2027-01-01' });
  });

  it('LAST_MONTH is the whole previous calendar month', () => {
    expect(dateRangeFor('LAST_MONTH', '2026-12-11')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(dateRangeFor('LAST_MONTH', '2026-12-01')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
  });

  it('LAST_MONTH crosses a year boundary', () => {
    expect(dateRangeFor('LAST_MONTH', '2027-01-15')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  });

  it('LAST_MONTH knows February, including a leap year', () => {
    expect(dateRangeFor('LAST_MONTH', '2027-03-10')).toEqual({ from: '2027-02-01', to: '2027-02-28' });
    expect(dateRangeFor('LAST_MONTH', '2028-03-10')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
  });

  it('THIS_WEEK runs from Monday to today', () => {
    expect(dateRangeFor('THIS_WEEK', '2026-12-11')).toEqual({ from: '2026-12-07', to: '2026-12-11' }); // Friday
    expect(dateRangeFor('THIS_WEEK', '2026-12-07')).toEqual({ from: '2026-12-07', to: '2026-12-07' }); // Monday
    expect(dateRangeFor('THIS_WEEK', '2026-12-13')).toEqual({ from: '2026-12-07', to: '2026-12-13' }); // Sunday
  });

  it('LAST_5_DAYS and LAST_7_DAYS count today as one of the days, and can cross a month', () => {
    expect(dateRangeFor('LAST_5_DAYS', '2026-12-11')).toEqual({ from: '2026-12-07', to: '2026-12-11' });
    expect(dateRangeFor('LAST_7_DAYS', '2026-12-11')).toEqual({ from: '2026-12-05', to: '2026-12-11' });
    expect(dateRangeFor('LAST_7_DAYS', '2026-12-03')).toEqual({ from: '2026-11-27', to: '2026-12-03' });
  });

  it('every range starts on or before it ends', () => {
    for (const { preset } of DATE_RANGE_PRESETS) {
      for (const today of ['2026-12-01', '2026-12-11', '2027-01-01', '2028-02-29', '2026-12-31']) {
        const r = dateRangeFor(preset, today);
        expect(r.from <= r.to, `${preset} on ${today}`).toBe(true);
      }
    }
  });
});

describe('defaultAnalysisRange: the range a screen opens on', () => {
  it('is the 1st of the current month to today', () => {
    expect(defaultAnalysisRange(new Date('2026-12-11T06:00:00Z'))).toEqual({ from: '2026-12-01', to: '2026-12-11' });
  });

  it('uses India time, not UTC: at 23:30 UTC on the 30th it is already the 1st in India', () => {
    // 2026-11-30 23:30 UTC = 2026-12-01 05:00 IST
    expect(defaultAnalysisRange(new Date('2026-11-30T23:30:00Z'))).toEqual({ from: '2026-12-01', to: '2026-12-01' });
  });

  it('and just before 05:30 IST on the 11th it is still the 10th', () => {
    // 2026-12-10 23:59 UTC = 2026-12-11 05:29 IST -> 11th; 2026-12-10 18:00 UTC = 23:30 IST on the 10th
    expect(defaultAnalysisRange(new Date('2026-12-10T18:00:00Z')).to).toBe('2026-12-10');
    expect(defaultAnalysisRange(new Date('2026-12-10T18:30:00Z')).to).toBe('2026-12-11');
  });

  it('honours another time zone when asked', () => {
    expect(defaultAnalysisRange(new Date('2026-12-01T03:00:00Z'), 'America/New_York')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
  });
});

describe('matchingPreset', () => {
  it('names the preset a range equals, so the active button can be shown', () => {
    expect(matchingPreset({ from: '2026-12-01', to: '2026-12-11' }, '2026-12-11')).toBe('THIS_MONTH');
    expect(matchingPreset({ from: '2026-11-01', to: '2026-11-30' }, '2026-12-11')).toBe('LAST_MONTH');
    expect(matchingPreset({ from: '2026-12-05', to: '2026-12-11' }, '2026-12-11')).toBe('LAST_7_DAYS');
  });
  it('when two presets are the same range (on a Friday, this week = last 5 days) it names the first listed', () => {
    const friday = '2026-12-11';
    expect(dateRangeFor('THIS_WEEK', friday)).toEqual(dateRangeFor('LAST_5_DAYS', friday));
    expect(matchingPreset({ from: '2026-12-07', to: '2026-12-11' }, friday)).toBe('THIS_WEEK');
  });
  it('is null for a range typed by hand', () => {
    expect(matchingPreset({ from: '2026-12-02', to: '2026-12-09' }, '2026-12-11')).toBeNull();
  });
});
