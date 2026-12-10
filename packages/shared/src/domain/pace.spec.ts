import { describe, expect, it } from 'vitest';

import {
  PACE_REVIEW_DECISIONS,
  PACE_STATUS_HELP,
  PACE_STATUS_LABEL,
  PACE_RULES,
  shouldInheritReview,
  classifyPace,
  countSharedClusters,
  measurePace,
  type PaceDifficulty,
  type PaceMetrics,
  type PaceSubmission,
} from './pace';

const T0 = 1_800_000_000; // an arbitrary epoch-seconds origin
const sub = (
  titleSlug: string,
  at: number,
  over: Partial<PaceSubmission> = {},
): PaceSubmission => ({ titleSlug, at: T0 + at, accepted: true, difficulty: 'MEDIUM', assigned: true, ...over });
const measure = (submissions: PaceSubmission[], extra: Partial<Parameters<typeof measurePace>[0]> = {}) =>
  measurePace({ submissions, windowStartAt: T0, ...extra });

describe('measurePace: what counts as a fast first-try accept', () => {
  it('counts a Medium accepted on its first submission, soon after the previous one', () => {
    const m = measure([sub('a', 0), sub('b', 30)]);
    expect(m.firstTryAccepts).toBe(2);
    expect(m.fastFirstTry).toBe(1); // b: 30s after a. a has nothing before it, so it cannot be fast
    expect(m.examples).toEqual([{ titleSlug: 'b', difficulty: 'MEDIUM', gapSeconds: 30, at: T0 + 30, assigned: true }]);
  });

  it('uses a strict "under" boundary, per difficulty', () => {
    const at = (difficulty: PaceDifficulty, gap: number) =>
      measure([sub('a', 0, { difficulty }), sub('b', gap, { difficulty })]).fastFirstTry;
    expect(at('EASY', 59)).toBe(1);
    expect(at('EASY', 60)).toBe(0);
    expect(at('MEDIUM', 119)).toBe(1);
    expect(at('MEDIUM', 120)).toBe(0);
    expect(at('HARD', 239)).toBe(1);
    expect(at('HARD', 240)).toBe(0);
  });

  it('is not fast when the student had tried the problem before (it is no longer a first try)', () => {
    const m = measure([sub('b', 0, { accepted: false }), sub('a', 5), sub('b', 20)]);
    // b: failed at 0, accepted at 20 -> not a first try. a: accepted 5s after the failed b -> a first try, fast.
    expect(m.firstTryAccepts).toBe(1);
    expect(m.fastFirstTry).toBe(1);
    expect(m.examples[0]!.titleSlug).toBe('a');
  });

  it('ignores a re-submission of a problem the student already solved', () => {
    const m = measure([sub('a', 0), sub('a', 10), sub('b', 600)], { priorAccepted: new Set(['b']) });
    expect(m.firstEverAccepts).toBe(1); // only the first accept of a; b was solved long ago
    expect(m.firstTryAccepts).toBe(1);
  });

  it('does not count a long wait before a problem as fast, even though it was a first try', () => {
    const m = measure([sub('a', 0), sub('b', 4000)]);
    expect(m.firstTryAccepts).toBe(2);
    expect(m.fastFirstTry).toBe(0);
  });

  it('measures the gap to the previous submission of a DIFFERENT problem, whatever its result', () => {
    const m = measure([sub('a', 0), sub('x', 10, { accepted: false }), sub('b', 25)]);
    expect(m.examples.find((e) => e.titleSlug === 'b')!.gapSeconds).toBe(15);
  });

  it('never guesses: an unknown difficulty is left out of the share and counted separately', () => {
    const m = measure([sub('a', 0), sub('b', 5, { difficulty: null }), sub('c', 10)]);
    expect(m.unknownDifficulty).toBe(1);
    expect(m.firstTryAccepts).toBe(2); // a and c; b is not in the denominator
    expect(m.firstEverAccepts).toBe(3);
  });

  it('uses earlier activity as context but only counts accepts inside the window', () => {
    const before = sub('prev', -30);
    const m = measure([before, sub('a', 10)], {});
    expect(m.firstEverAccepts).toBe(1); // prev is before the window
    expect(m.examples[0]).toMatchObject({ titleSlug: 'a', gapSeconds: 40 });
  });

  it('reports no share (not 0%) when there is nothing to measure', () => {
    expect(measure([]).fastShare).toBeNull();
  });

  it('keeps only the fastest examples, fastest first', () => {
    const rows: PaceSubmission[] = [];
    let t = 0;
    [50, 10, 40, 20, 30].forEach((gap, i) => {
      rows.push(sub(`m${i}-prev`, t, { difficulty: 'EASY' }));
      t += gap;
      rows.push(sub(`m${i}`, t));
      t += 500;
    });
    const m = measure(rows);
    expect(m.examples.map((e) => e.gapSeconds)).toEqual([10, 20, 30]);
    expect(m.examples).toHaveLength(PACE_RULES.maxExamples);
  });
});

describe('measurePace: bursts', () => {
  const med = (slug: string, at: number) => sub(slug, at);
  it('finds three Medium/Hard accepts inside ten minutes (inclusive)', () => {
    expect(measure([med('a', 0), med('b', 300), med('c', 600)]).burstSize).toBe(3);
    expect(measure([med('a', 0), med('b', 300), med('c', 601)]).burstSize).toBe(2);
  });
  it('does not count Easy problems toward a burst', () => {
    const e = (slug: string, at: number) => sub(slug, at, { difficulty: 'EASY' });
    expect(measure([e('a', 0), e('b', 10), e('c', 20), e('d', 30)]).burstSize).toBe(0);
  });
  it('reports the largest burst, not the first', () => {
    const rows = [med('a', 0), med('b', 100), med('c', 5000), med('d', 5100), med('e', 5200), med('f', 5300)];
    expect(measure(rows).burstSize).toBe(4);
  });
});

describe('countSharedClusters', () => {
  const a = (studentId: string, at: number, over: { group?: string; titleSlug?: string } = {}) => ({
    studentId, group: over.group ?? 'JECRC', titleSlug: over.titleSlug ?? 'two-sum', at: T0 + at,
  });

  it('counts students of one campus who accepted the same problem within five minutes', () => {
    const c = countSharedClusters([a('s1', 0), a('s2', 100), a('s3', 299)]);
    expect([...c.entries()].sort()).toEqual([['s1', 1], ['s2', 1], ['s3', 1]]);
  });
  it('needs three students, not two', () => {
    expect(countSharedClusters([a('s1', 0), a('s2', 60)]).size).toBe(0);
  });
  it('needs all three inside five minutes, not spread over ten', () => {
    // s1 and s3 are 400s apart: only two of the three fall inside any one five-minute window
    expect(countSharedClusters([a('s1', 0), a('s2', 200), a('s3', 400)]).size).toBe(0);
  });
  it('does not mix campuses or problems', () => {
    expect(countSharedClusters([a('s1', 0), a('s2', 10, { group: 'RVU' }), a('s3', 20)]).size).toBe(0);
    expect(countSharedClusters([a('s1', 0), a('s2', 10, { titleSlug: 'other' }), a('s3', 20)]).size).toBe(0);
  });
  it('treats a spread-out run as separate clusters only when a window is exhausted', () => {
    const rows = [a('s1', 0), a('s2', 10), a('s3', 20), a('s4', 1000), a('s5', 1010), a('s6', 1020)];
    const c = countSharedClusters(rows);
    expect(c.get('s1')).toBe(1);
    expect(c.get('s4')).toBe(1);
    expect(c.size).toBe(6);
  });
  it('counts one student once per cluster, however many times they submit', () => {
    const c = countSharedClusters([a('s1', 0), a('s1', 5), a('s2', 10), a('s3', 20)]);
    expect(c.get('s1')).toBe(1);
  });
});

describe('classifyPace', () => {
  const base: PaceMetrics = {
    firstEverAccepts: 12, firstTryAccepts: 10, fastFirstTry: 8, fastShare: 0.8,
    burstSize: 4, unknownDifficulty: 0, examples: [], accepts: [],
  };

  it('is REVIEW when the fast share and a burst are both present', () => {
    expect(classifyPace(base, 0).tier).toBe('REVIEW');
  });
  it('is HIGH only with two or more shared-answer clusters on top', () => {
    expect(classifyPace(base, 1).tier).toBe('REVIEW');
    expect(classifyPace(base, 2).tier).toBe('HIGH');
  });
  it('needs the fast share (one signal alone is not enough)', () => {
    expect(classifyPace({ ...base, fastShare: 0.69, fastFirstTry: 7 }, 5).tier).toBeNull();
  });
  it('needs the burst', () => {
    expect(classifyPace({ ...base, burstSize: 2 }, 5).tier).toBeNull();
  });
  it('needs enough first-try accepts to call it a pattern', () => {
    expect(classifyPace({ ...base, firstTryAccepts: 5, fastFirstTry: 5, fastShare: 1 }, 5).tier).toBeNull();
  });
  it('never flags a student with no data', () => {
    expect(classifyPace({ ...base, firstTryAccepts: 0, fastFirstTry: 0, fastShare: null, burstSize: 0 }, 0).tier).toBeNull();
  });
  it('words the reasons as observations, with the real numbers', () => {
    const r = classifyPace(base, 2).reasons.join(' ');
    expect(r).toContain('8 of 10 first-try accepts (80%)');
    expect(r).toContain('4 Medium/Hard problems');
    expect(r).toContain('2 times');
    expect(r.toLowerCase()).not.toMatch(/cheat|copied|plagiar/);
  });
});

describe('shouldInheritReview: a mentor\'s decision carries to tomorrow\'s flag', () => {
  it('carries a decision forward when the tier is the same', () => {
    for (const status of ['REVIEWED', 'FALSE_POSITIVE', 'CONFIRMED'] as const) {
      expect(shouldInheritReview({ tier: 'REVIEW', status }, 'REVIEW')).toBe(true);
      expect(shouldInheritReview({ tier: 'HIGH', status }, 'HIGH')).toBe(true);
    }
  });
  it('does not carry anything that was never decided', () => {
    expect(shouldInheritReview({ tier: 'REVIEW', status: 'OPEN' }, 'REVIEW')).toBe(false);
  });
  it('does not hide an escalation from Review to High: the classmates\' answers were never looked at', () => {
    expect(shouldInheritReview({ tier: 'REVIEW', status: 'FALSE_POSITIVE' }, 'HIGH')).toBe(false);
    expect(shouldInheritReview({ tier: 'REVIEW', status: 'CONFIRMED' }, 'HIGH')).toBe(false);
  });
  it('carries a decision made at High down to a later Review', () => {
    expect(shouldInheritReview({ tier: 'HIGH', status: 'FALSE_POSITIVE' }, 'REVIEW')).toBe(true);
  });
  it('has a label and an explanation for every status, and the three decisions exclude OPEN', () => {
    for (const s of ['OPEN', 'REVIEWED', 'FALSE_POSITIVE', 'CONFIRMED'] as const) {
      expect(PACE_STATUS_LABEL[s]).toBeTruthy();
      expect(PACE_STATUS_HELP[s]).toBeTruthy();
    }
    expect(PACE_REVIEW_DECISIONS).toEqual(['REVIEWED', 'FALSE_POSITIVE', 'CONFIRMED']);
  });
});
