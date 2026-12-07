import { describe, expect, it } from 'vitest';

import {
  PRACTICE_COLUMN_DEFINITIONS,
  practiceWindow,
  practiceWindowFor,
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
      credited: [],
      // 19 accepted submissions but only 9 different problems (the SRM "Udeep" shape).
      submissions: [
        ...Array.from({ length: 9 }, (_, i) => sub('u', `p${i}`, '2026-11-24')),
        ...Array.from({ length: 10 }, (_, i) => sub('u', `p${i % 9}`, '2026-11-25')),
      ],
      assigned: [],
    });
    expect(r.get('u')).toMatchObject({ solvedAll: 9, solvedAssigned: 0, ownPractice: 9 });
  });

  it('splits assigned from own practice', () => {
    const r = summarisePractice({
      studentIds: ['k', 'p'],
      window,
      credited: [],
      submissions: [
        sub('k', 'a', '2026-11-24'), sub('k', 'b', '2026-11-24'), sub('k', 'c', '2026-11-24'),
        sub('p', 'x', '2026-11-24'), sub('p', 'y', '2026-11-25'),
      ],
      assigned: [
        { studentId: 'k', titleSlug: 'a' }, { studentId: 'k', titleSlug: 'b' }, { studentId: 'k', titleSlug: 'c' },
        { studentId: 'p', titleSlug: 'a' },
      ],
    });
    expect(r.get('k')).toMatchObject({ solvedAll: 3, solvedAssigned: 3, ownPractice: 0 }); // only did the set
    expect(r.get('p')).toMatchObject({ solvedAll: 2, solvedAssigned: 0, ownPractice: 2 }); // all of it their own
  });

  it('treats an assigned problem solved on the wrong day, or early, as assigned, not own practice', () => {
    const r = summarisePractice({
      studentIds: ['t'],
      window,
      credited: [],
      submissions: [sub('t', 'monday-set', '2026-11-27'), sub('t', 'sunday-set', '2026-11-26')],
      assigned: [{ studentId: 't', titleSlug: 'monday-set' }, { studentId: 't', titleSlug: 'sunday-set' }],
    });
    expect(r.get('t')).toMatchObject({ solvedAll: 2, solvedAssigned: 2, ownPractice: 0 });
  });

  it('ignores failed submissions, other weeks, and days after the end date', () => {
    const r = summarisePractice({
      studentIds: ['u'],
      window,
      credited: [],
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
    expect(r.get('u')).toMatchObject({ solvedAll: 2, solvedAssigned: 0, ownPractice: 2 });
  });

  it('keeps students separate and returns zeros, not gaps, for students with no activity', () => {
    const r = summarisePractice({
      studentIds: ['a', 'b', 'idle'],
      window,
      credited: [],
      submissions: [sub('a', 'p', '2026-11-24'), sub('b', 'p', '2026-11-25')],
      assigned: [{ studentId: 'a', titleSlug: 'p' }],
    });
    expect(r.get('a')).toMatchObject({ solvedAll: 1, solvedAssigned: 1, ownPractice: 0 });
    expect(r.get('b')).toMatchObject({ solvedAll: 1, solvedAssigned: 0, ownPractice: 1 }); // same problem, not assigned to b
    expect(r.get('idle')).toMatchObject({ solvedAll: 0, solvedAssigned: 0, ownPractice: 0 });
    expect(r.size).toBe(3);
  });

  it('ignores submissions from students that were not asked about', () => {
    const r = summarisePractice({ studentIds: ['a'], window, credited: [], submissions: [sub('zzz', 'p', '2026-11-24')], assigned: [] });
    expect([...r.keys()]).toEqual(['a']);
  });
});

describe('practice column wording', () => {
  it('defines exactly the columns in the table: Total, Other day, Others, and the dash', () => {
    expect(PRACTICE_COLUMN_DEFINITIONS.map((d) => d.term)).toEqual(['Total', 'Other day', 'Others', '\u2014']);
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
});


describe('Total = on the day + other day + Others (the identity every row must satisfy)', () => {
  const window = practiceWindow('2026-12-04'); // Mon 30 Nov - Fri 4 Dec, assigned set read to Sun 6 Dec
  const a = (studentId: string, ...slugs: string[]) => slugs.map((titleSlug) => ({ studentId, titleSlug }));

  it("splits assigned problems into 'solved on their own day' and 'solved on another day'", () => {
    // Kantu-shaped: solved 4 assigned problems, none on the day they were assigned (catch-ups).
    // Saran-shaped: solved 3 assigned problems, all on the day.
    const r = summarisePractice({
      studentIds: ['kantu', 'saran'],
      window,
      assigned: [...a('kantu', 'm1', 'm2', 'm3', 'm4', 'f1'), ...a('saran', 's1', 's2', 's3')],
      credited: a('saran', 's1', 's2', 's3'),
      submissions: [
        sub('kantu', 'm1', '2026-12-02'), sub('kantu', 'm2', '2026-12-02'), sub('kantu', 'm3', '2026-12-04'), sub('kantu', 'm4', '2026-12-04'),
        sub('kantu', 'own-1', '2026-12-03'),
        sub('saran', 's1', '2026-12-01'), sub('saran', 's2', '2026-12-02'), sub('saran', 's3', '2026-12-03'),
      ],
    });
    expect(r.get('kantu')).toEqual({ solvedAll: 5, solvedAssigned: 4, ownPractice: 1, solvedOnDay: 0, solvedOtherDay: 4 });
    expect(r.get('saran')).toEqual({ solvedAll: 3, solvedAssigned: 3, ownPractice: 0, solvedOnDay: 3, solvedOtherDay: 0 });
  });

  it('a problem credited on its day but also solved again on another day counts once, as on the day', () => {
    const r = summarisePractice({
      studentIds: ['u'], window, assigned: a('u', 'p'), credited: a('u', 'p'),
      submissions: [sub('u', 'p', '2026-12-01'), sub('u', 'p', '2026-12-03')],
    });
    expect(r.get('u')).toEqual({ solvedAll: 1, solvedAssigned: 1, ownPractice: 0, solvedOnDay: 1, solvedOtherDay: 0 });
  });

  it('a credit with no accepted submission inside the window is not counted (e.g. an older, ever-solved status)', () => {
    const r = summarisePractice({
      studentIds: ['u'], window, assigned: a('u', 'old', 'new'), credited: a('u', 'old', 'new'),
      submissions: [sub('u', 'new', '2026-12-03'), sub('u', 'old', '2026-11-20')], // 'old' was solved weeks ago
    });
    expect(r.get('u')).toEqual({ solvedAll: 1, solvedAssigned: 1, ownPractice: 0, solvedOnDay: 1, solvedOtherDay: 0 });
  });

  it('a credit for a problem that is not in the assigned set is ignored', () => {
    const r = summarisePractice({
      studentIds: ['u'], window, assigned: a('u', 'x'), credited: a('u', 'ghost'),
      submissions: [sub('u', 'ghost', '2026-12-02')],
    });
    expect(r.get('u')).toEqual({ solvedAll: 1, solvedAssigned: 0, ownPractice: 1, solvedOnDay: 0, solvedOtherDay: 0 });
  });

  it('holds for 2,000 random students: Total = on the day + other day + Others, and Total - Others = assigned solved', () => {
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const ids = Array.from({ length: 2000 }, (_, i) => `s${i}`);
    const assigned: { studentId: string; titleSlug: string }[] = [];
    const credited: { studentId: string; titleSlug: string }[] = [];
    const submissions: PracticeSubmission[] = [];
    const days = ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'];
    for (const id of ids) {
      for (let i = 0; i < 24; i++) {
        const slug = `q${i}`;
        if (rnd() < 0.8) assigned.push({ studentId: id, titleSlug: slug });
        if (rnd() < 0.4) submissions.push(sub(id, slug, days[Math.floor(rnd() * days.length)]!, rnd() < 0.9 ? 'ACCEPTED' : 'WRONG_ANSWER'));
        if (rnd() < 0.3) credited.push({ studentId: id, titleSlug: slug });
      }
      for (let i = 0; i < Math.floor(rnd() * 6); i++) submissions.push(sub(id, `own${i}`, days[Math.floor(rnd() * days.length)]!));
    }
    const r = summarisePractice({ studentIds: ids, window, submissions, assigned, credited });
    for (const id of ids) {
      const p = r.get(id)!;
      expect(p.solvedAll).toBe(p.solvedOnDay + p.solvedOtherDay + p.ownPractice);
      expect(p.solvedAll - p.ownPractice).toBe(p.solvedAssigned);
      expect(p.solvedAssigned).toBe(p.solvedOnDay + p.solvedOtherDay);
      expect(p.solvedOnDay).toBeGreaterThanOrEqual(0);
      expect(p.solvedOtherDay).toBeGreaterThanOrEqual(0);
      expect(p.ownPractice).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('legend states the identity so the columns cannot be misread', () => {
  const text = PRACTICE_COLUMN_DEFINITIONS.map((d) => `${d.term}: ${d.rule}. ${d.description}`).join(' ');
  it('says Total = Solved + Other day + Others', () => {
    expect(text).toContain('Total = Solved + Other day + Others');
  });
  it("says 'Solved' credits only a solve made on the assigned day, and that Other day is not in it", () => {
    expect(text).toMatch(/Solved.*(own day|same day|day they were assigned)/);
    expect(PRACTICE_COLUMN_DEFINITIONS.find((d) => d.term === 'Other day')!.description).toContain('not counted in "Solved"');
  });
});


describe('practiceWindowFor: the window is the dates selected on the page', () => {
  it('covers exactly the selected dates, and reads the assigned set across the whole calendar weeks they touch', () => {
    // The page default "Last 5 days" on a Monday: Thu 3 Dec -> Mon 7 Dec. Used to collapse to Mon 7 Dec alone.
    expect(practiceWindowFor('2026-12-03', '2026-12-07')).toEqual({
      from: '2026-12-03', to: '2026-12-07', weekStart: '2026-11-30', weekEnd: '2026-12-13',
    });
  });

  it('is identical to the old Monday-to-date week whenever the range starts on a Monday', () => {
    for (const asOf of ['2026-11-30', '2026-12-02', '2026-12-04', '2026-12-06']) {
      expect(practiceWindowFor(practiceWindow(asOf).from, asOf)).toEqual(practiceWindow(asOf));
    }
  });

  it('handles a single day, a Sunday end, and ranges across several weeks and a year end', () => {
    expect(practiceWindowFor('2026-12-07', '2026-12-07')).toEqual({ from: '2026-12-07', to: '2026-12-07', weekStart: '2026-12-07', weekEnd: '2026-12-13' });
    expect(practiceWindowFor('2026-12-01', '2026-12-06')).toMatchObject({ weekStart: '2026-11-30', weekEnd: '2026-12-06' });
    expect(practiceWindowFor('2026-11-13', '2026-12-07')).toMatchObject({ weekStart: '2026-11-09', weekEnd: '2026-12-13' });
    expect(practiceWindowFor('2026-12-30', '2027-01-02')).toMatchObject({ weekStart: '2026-12-28', weekEnd: '2027-01-03' });
  });

  it('rejects a malformed day or a start after the end', () => {
    expect(() => practiceWindowFor('nope', '2026-12-07')).toThrow();
    expect(() => practiceWindowFor('2026-12-03', 'nope')).toThrow();
    expect(() => practiceWindowFor('2026-12-08', '2026-12-07')).toThrow(/after/);
  });

  it('counts solves from the first selected day, not just the last week (the all-zero Monday bug)', () => {
    const window = practiceWindowFor('2026-12-03', '2026-12-07');
    const r = summarisePractice({
      studentIds: ['aditya'],
      window,
      credited: [{ studentId: 'aditya', titleSlug: 'a' }, { studentId: 'aditya', titleSlug: 'b' }],
      assigned: [{ studentId: 'aditya', titleSlug: 'a' }, { studentId: 'aditya', titleSlug: 'b' }, { studentId: 'aditya', titleSlug: 'c' }],
      submissions: [
        sub('aditya', 'a', '2026-12-03'), sub('aditya', 'b', '2026-12-04'), sub('aditya', 'c', '2026-12-05'),
        sub('aditya', 'own', '2026-12-04'),
        sub('aditya', 'before-range', '2026-12-02'), // the day before the range: not counted
      ],
    });
    expect(r.get('aditya')).toEqual({ solvedAll: 4, solvedAssigned: 3, ownPractice: 1, solvedOnDay: 2, solvedOtherDay: 1 });
    // with the OLD window (Monday 7 Dec only) the same student reads 0 across the board
    const old = summarisePractice({ studentIds: ['aditya'], window: practiceWindow('2026-12-07'), credited: [], assigned: [], submissions: [sub('aditya', 'a', '2026-12-03')] });
    expect(old.get('aditya')).toMatchObject({ solvedAll: 0 });
  });
});

describe('legend describes the selected dates, not "this week"', () => {
  const total = PRACTICE_COLUMN_DEFINITIONS.find((d) => d.term === 'Total')!;
  it('Total is about the selected dates', () => {
    expect(total.rule).toContain('selected dates');
    expect(total.description).toContain('Start Date');
    expect(total.description).toContain('End Date');
    expect(`${total.rule} ${total.description}`).not.toMatch(/from Monday/);
  });
});
