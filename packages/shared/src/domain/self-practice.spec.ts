import { describe, expect, it } from 'vitest';

import {
  PRACTICE_COLUMN_DEFINITIONS,
  PRACTICE_COLUMN_NOTES,
  practiceWindow,
  summarisePractice,
  type PracticeSubmission,
} from './self-practice';

const sub = (studentId: string, titleSlug: string, dayKey: string, status = 'ACCEPTED'): PracticeSubmission => ({
  studentId,
  titleSlug,
  status,
  dayKey,
});

describe('practiceWindow', () => {
  it('is the Monday-to-Sunday week containing the date, counted up to that date', () => {
    expect(practiceWindow('2026-11-27')).toEqual({ weekStart: '2026-11-23', weekEnd: '2026-11-29', from: '2026-11-23', to: '2026-11-27' }); // Friday
    expect(practiceWindow('2026-11-23')).toMatchObject({ weekStart: '2026-11-23', to: '2026-11-23' }); // Monday
    expect(practiceWindow('2026-11-29')).toMatchObject({ weekStart: '2026-11-23', weekEnd: '2026-11-29' }); // Sunday belongs to the week it ends
    expect(practiceWindow('2026-11-30')).toMatchObject({ weekStart: '2026-11-30', weekEnd: '2026-12-06' }); // next Monday starts a new week
  });

  it('crosses month and year boundaries', () => {
    expect(practiceWindow('2026-12-02')).toMatchObject({ weekStart: '2026-11-30', weekEnd: '2026-12-06' });
    expect(practiceWindow('2027-01-01')).toMatchObject({ weekStart: '2026-12-28', weekEnd: '2027-01-03' });
  });

  it('rejects a malformed day key', () => {
    expect(() => practiceWindow('nope')).toThrow();
  });
});

describe('summarisePractice', () => {
  const window = practiceWindow('2026-11-27'); // Mon 23 - Fri 27, assigned set read to Sun 29

  it('counts different problems, not accepted submissions', () => {
    const r = summarisePractice({
      studentIds: ['u'],
      window,
      // 19 accepted submissions but only 9 different problems (the SRM "Udeep" shape).
      submissions: [
        ...Array.from({ length: 9 }, (_, i) => sub('u', `p${i}`, '2026-11-24')),
        ...Array.from({ length: 10 }, (_, i) => sub('u', `p${i % 9}`, '2026-11-25')),
      ],
      assigned: [],
    });
    expect(r.get('u')).toEqual({ solvedAll: 9, solvedAssigned: 0, ownPractice: 9 });
  });

  it('splits assigned from own practice', () => {
    const r = summarisePractice({
      studentIds: ['k', 'p'],
      window,
      submissions: [
        sub('k', 'a', '2026-11-24'), sub('k', 'b', '2026-11-24'), sub('k', 'c', '2026-11-24'),
        sub('p', 'x', '2026-11-24'), sub('p', 'y', '2026-11-25'),
      ],
      assigned: [
        { studentId: 'k', titleSlug: 'a' }, { studentId: 'k', titleSlug: 'b' }, { studentId: 'k', titleSlug: 'c' },
        { studentId: 'p', titleSlug: 'a' },
      ],
    });
    expect(r.get('k')).toEqual({ solvedAll: 3, solvedAssigned: 3, ownPractice: 0 }); // only did the set
    expect(r.get('p')).toEqual({ solvedAll: 2, solvedAssigned: 0, ownPractice: 2 }); // all of it their own
  });

  it('treats an assigned problem solved on the wrong day, or early, as assigned, not own practice', () => {
    const r = summarisePractice({
      studentIds: ['t'],
      window,
      submissions: [sub('t', 'monday-set', '2026-11-27'), sub('t', 'sunday-set', '2026-11-26')],
      assigned: [{ studentId: 't', titleSlug: 'monday-set' }, { studentId: 't', titleSlug: 'sunday-set' }],
    });
    expect(r.get('t')).toEqual({ solvedAll: 2, solvedAssigned: 2, ownPractice: 0 });
  });

  it('ignores failed submissions, other weeks, and days after the end date', () => {
    const r = summarisePractice({
      studentIds: ['u'],
      window,
      submissions: [
        sub('u', 'failed', '2026-11-24', 'WRONG_ANSWER'),
        sub('u', 'attempted', '2026-11-24', 'ATTEMPTED_NOT_ACCEPTED'),
        sub('u', 'last-week', '2026-11-22'),
        sub('u', 'future', '2026-11-28'),
        sub('u', 'in-window-first-day', '2026-11-23'),
        sub('u', 'in-window-last-day', '2026-11-27'),
      ],
      assigned: [],
    });
    expect(r.get('u')).toEqual({ solvedAll: 2, solvedAssigned: 0, ownPractice: 2 });
  });

  it('keeps students separate and returns zeros, not gaps, for students with no activity', () => {
    const r = summarisePractice({
      studentIds: ['a', 'b', 'idle'],
      window,
      submissions: [sub('a', 'p', '2026-11-24'), sub('b', 'p', '2026-11-25')],
      assigned: [{ studentId: 'a', titleSlug: 'p' }],
    });
    expect(r.get('a')).toEqual({ solvedAll: 1, solvedAssigned: 1, ownPractice: 0 });
    expect(r.get('b')).toEqual({ solvedAll: 1, solvedAssigned: 0, ownPractice: 1 }); // same problem, not assigned to b
    expect(r.get('idle')).toEqual({ solvedAll: 0, solvedAssigned: 0, ownPractice: 0 });
    expect(r.size).toBe(3);
  });

  it('ignores submissions from students that were not asked about', () => {
    const r = summarisePractice({ studentIds: ['a'], window, submissions: [sub('zzz', 'p', '2026-11-24')], assigned: [] });
    expect([...r.keys()]).toEqual(['a']);
  });
});

describe('practice column wording', () => {
  it('defines exactly the columns in the table: Total, Others, and the dash', () => {
    expect(PRACTICE_COLUMN_DEFINITIONS.map((d) => d.term)).toEqual(['Total', 'Others', '\u2014']);
  });

  it('every definition has a rule and an explanation, with no trailing full stop on the rule', () => {
    for (const d of PRACTICE_COLUMN_DEFINITIONS) {
      expect(d.rule.length).toBeGreaterThan(5);
      expect(d.description.length).toBeGreaterThan(20);
      expect(d.rule.endsWith('.')).toBe(false);
    }
  });

  it('says what readers most need to know: this week up to the End Date, assigned vs not, unknown is not zero', () => {
    const text = PRACTICE_COLUMN_DEFINITIONS.map((d) => `${d.rule} ${d.description}`).join(' ');
    expect(text).toContain('End Date');
    expect(text).toContain('not assigned');
    expect(text).toContain('does not mean zero');
    expect(text).toContain('Total \u2212 Others');
  });

  it('warns that the figures are minimums and are not a score', () => {
    const notes = PRACTICE_COLUMN_NOTES.join(' ');
    expect(notes).toContain('minimum');
    expect(notes).toContain('20 submissions');
    expect(notes).toContain('never affect bands');
  });
});
