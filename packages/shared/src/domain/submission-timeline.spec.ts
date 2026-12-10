import { describe, expect, it } from 'vitest';

import { buildTimeline, formatGap, type TimelineSubmission } from './submission-timeline';

const T0 = 1_800_000_000;
let n = 0;
const sub = (titleSlug: string, at: number, accepted = true, over: Partial<TimelineSubmission> = {}): TimelineSubmission => ({
  id: `id-${String(++n).padStart(4, '0')}`, at: T0 + at, titleSlug, title: titleSlug, accepted, language: 'python3',
  difficulty: 'MEDIUM', assigned: true, ...over,
});

describe('buildTimeline: the gaps between consecutive submissions', () => {
  it('gives the time between Q1 and Q2, and Q2 and Q3, in order', () => {
    // 10:01:00, 10:02:00, 10:02:15
    const rows = buildTimeline([sub('q1', 0), sub('q2', 60), sub('q3', 75)]);
    expect(rows.map((r) => r.n)).toEqual([1, 2, 3]);
    expect(rows.map((r) => r.gapSeconds)).toEqual([null, 60, 15]);
    expect(rows.map((r) => r.gapFromAcceptedSeconds)).toEqual([null, 60, 15]);
  });

  it('puts them in time order whatever order they arrive in', () => {
    const rows = buildTimeline([sub('c', 300), sub('a', 0), sub('b', 100)]);
    expect(rows.map((r) => r.titleSlug)).toEqual(['a', 'b', 'c']);
    expect(rows.map((r) => r.gapSeconds)).toEqual([null, 100, 200]);
  });

  it('counts a failed attempt in the plain gap, but not in the gap between accepted ones', () => {
    // Q1 accepted at 0, Q2 fails at 40, Q2 accepted at 90
    const rows = buildTimeline([sub('q1', 0), sub('q2', 40, false), sub('q2', 90)]);
    expect(rows.map((r) => r.gapSeconds)).toEqual([null, 40, 50]);
    expect(rows.map((r) => r.gapFromAcceptedSeconds)).toEqual([null, null, 90]);
  });

  it('has no accepted-to-accepted gap for the first accepted of the day, even after failures', () => {
    const rows = buildTimeline([sub('q1', 0, false), sub('q1', 30)]);
    expect(rows[1]!.gapFromAcceptedSeconds).toBeNull();
    expect(rows[1]!.gapSeconds).toBe(30);
  });

  it('gives a failed row no accepted-to-accepted gap', () => {
    const rows = buildTimeline([sub('q1', 0), sub('q2', 20, false)]);
    expect(rows[1]!.gapFromAcceptedSeconds).toBeNull();
  });

  it('reports a zero gap for two submissions in the same second, in a stable order', () => {
    const a = sub('a', 10); const b = sub('b', 10);
    const rows = buildTimeline([b, a]);
    expect(rows.map((r) => r.titleSlug)).toEqual(['a', 'b']); // by id, so always the same
    expect(rows[1]!.gapSeconds).toBe(0);
  });

  it('is empty for a day with no submissions, and the first row has no gap', () => {
    expect(buildTimeline([])).toEqual([]);
    expect(buildTimeline([sub('x', 5)])[0]).toMatchObject({ n: 1, gapSeconds: null, gapFromAcceptedSeconds: null });
  });

  it('passes the facts through untouched: it judges nothing', () => {
    const [row] = buildTimeline([sub('x', 0, true, { difficulty: null, assigned: false, language: null })]);
    expect(row).toMatchObject({ difficulty: null, assigned: false, language: null, accepted: true });
    expect(Object.keys(row!).sort()).toEqual(
      ['accepted', 'assigned', 'at', 'difficulty', 'gapFromAcceptedSeconds', 'gapSeconds', 'id', 'language', 'n', 'title', 'titleSlug'],
    ); // no flag, score, label or threshold in the data
  });

  it('does not change what it is given', () => {
    const input = [sub('b', 50), sub('a', 0)];
    const copy = JSON.stringify(input);
    buildTimeline(input);
    expect(JSON.stringify(input)).toBe(copy);
  });
});

describe('formatGap', () => {
  it('reads seconds, minutes and hours the way people say them', () => {
    expect(formatGap(0)).toBe('0s');
    expect(formatGap(15)).toBe('15s');
    expect(formatGap(59)).toBe('59s');
    expect(formatGap(60)).toBe('1m 00s');
    expect(formatGap(65)).toBe('1m 05s');
    expect(formatGap(3599)).toBe('59m 59s');
    expect(formatGap(3600)).toBe('1h 00m');
    expect(formatGap(3720)).toBe('1h 02m');
  });
  it('shows a dash for "no previous submission", which is not the same as 0s', () => {
    expect(formatGap(null)).toBe('\u2014');
    expect(formatGap(null)).not.toBe(formatGap(0));
  });
});
