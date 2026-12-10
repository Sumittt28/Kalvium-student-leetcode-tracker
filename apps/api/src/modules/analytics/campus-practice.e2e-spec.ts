/**
 * The "Solved (selected dates)" columns against a real database.
 *
 * One identity must hold on EVERY row of the Coding Hours overview, because mentors read the
 * columns side by side:
 *
 *      Total  =  Solved (on the day)  +  Other day  +  Others
 *      Total - Others  =  assigned problems solved that week, on any day
 *
 * It broke on the page whenever a student solved an assigned problem on a day other than the one it
 * was assigned: the Weekly "Solved" column (same-day rule) said 0 while Total - Others said 8, and
 * nothing on screen showed where the difference was. The suite builds one student per behaviour, with
 * real submissions and real per-day statuses, and asserts the identity row by row.
 *
 * Fixtures live under a unique prefix, in a far-future week, and are removed in `afterAll`.
 */

import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CampusAnalysisService } from './campus-analysis.service';
import { PaceService } from '../pace/pace.service';
import { MentorScopeService } from '../campuses/mentor-scope.service';
import { CampusesService } from '../campuses/campuses.service';
import { ProgramTimeService } from '../../common/services/program-time.service';
import type { RequestUser } from '../../common/decorators';

const prisma = new PrismaClient();
const RUN = `e2e-pr-${Date.now()}`;
const STAMP = Date.now().toString(36).toUpperCase();
const IST = '+05:30';

const WEEK_START = '2099-08-03'; // a Monday
const ASOF = '2099-08-05'; // Wednesday: Mon-Wed have happened; Thu and Fri are still ahead
const ASSIGNED_DAYS = ['2099-08-03', '2099-08-04', '2099-08-05', '2099-08-06', '2099-08-07']; // Mon-Fri, 2 problems each
const ENROLLED = '2099-07-01';

const at = (day: string, hhmm: string): Date => new Date(`${day}T${hhmm}:00${IST}`);
const time = new ProgramTimeService({ program: { timezone: 'Asia/Kolkata' } } as never);
const scope = new MentorScopeService(prisma as never);
const cache = { remember: (_k: string, _t: number, fn: () => unknown) => fn() } as never;
const campuses = new CampusesService(prisma as never, time, cache, scope);
const service = new CampusAnalysisService(prisma as never, time, scope, campuses, new PaceService(prisma as never, time, {} as never));
const admin = { id: '', email: 'a@x.invalid', name: 'Admin', role: 'ADMIN', studentId: null } as RequestUser;

let campusId: string;
let batchId: string;
const studentIds: Record<string, string> = {};
const problemIds: Record<string, string> = {}; // slug -> id
const assignmentIds: string[] = [];
const slug = (day: string, n: number): string => `${RUN}-${day}-${n}`.toLowerCase();
let submissionSeq = 0;

async function makeStudent(key: string, options: { syncStatus?: string } = {}): Promise<string> {
  const row = await prisma.student.create({
    data: {
      name: `${RUN} ${key}`,
      email: `${RUN}-${key}@pr.invalid`,
      leetcodeUsername: `${RUN}-${key}`,
      campusId,
      batchId,
      status: 'ACTIVE',
      createdAt: at(ENROLLED, '09:00'),
      campusHistory: { create: { toCampusId: campusId, effectiveFromDayKey: ENROLLED, source: 'MIGRATION' } },
      batchHistory: { create: { toBatchId: batchId, effectiveFromDayKey: ENROLLED, source: 'MIGRATION' } },
      syncState: { create: { status: (options.syncStatus ?? 'OK') as never, lastSyncedAt: at(ASOF, '08:00') } },
    },
  });
  studentIds[key] = row.id;
  return row.id;
}

/** An accepted (or failed) LeetCode submission on `day`; `dayKey` is the program day it falls on. */
async function submit(key: string, titleSlug: string, day: string, status: 'ACCEPTED' | 'ATTEMPTED_NOT_ACCEPTED' = 'ACCEPTED'): Promise<void> {
  await prisma.submission.create({
    data: {
      studentId: studentIds[key]!,
      problemId: problemIds[titleSlug] ?? null,
      providerSubmissionId: `${RUN}-${++submissionSeq}`,
      titleSlug,
      title: titleSlug,
      status,
      submittedAt: at(day, '15:00'),
      dayKey: day,
    },
  });
}

/**
 * The stored per-day status the rollup would write. `credited` = how many of that day's problems the
 * same-day rule credited (the first N, by position). The "Solved" column adds these up.
 */
async function scoreDay(key: string, day: string, credited: number): Promise<void> {
  const assignmentId = assignmentIds[ASSIGNED_DAYS.indexOf(day)]!;
  const status = await prisma.dailyStatus.create({
    data: { studentId: studentIds[key]!, dayKey: day, assignmentId, assignedCount: 2, solvedCount: credited, inWindowSolvedCount: credited, computedVersion: 2 },
  });
  const links = await prisma.assignmentProblem.findMany({ where: { assignmentId }, orderBy: { position: 'asc' } });
  await prisma.dailyProblemStatus.createMany({
    data: links.map((l, i) => ({
      dailyStatusId: status.id,
      problemId: l.problemId,
      position: l.position,
      status: i < credited ? ('ACCEPTED' as const) : ('NOT_ATTEMPTED' as const),
    })),
  });
}

beforeAll(async () => {
  campusId = (await prisma.campus.create({ data: { code: `PR${STAMP}`.slice(0, 10), name: `${RUN} campus`, codingHoursEnabled: true } })).id;
  batchId = (await prisma.batch.create({ data: { name: `${RUN} A`, code: 'A', campusId } })).id;
  for (const day of ASSIGNED_DAYS) {
    const problems = [];
    for (const n of [1, 2]) {
      const s = slug(day, n);
      const p = await prisma.problem.create({ data: { titleSlug: s, title: s, difficulty: 'EASY', url: `https://leetcode.com/problems/${s}/` } });
      problemIds[s] = p.id;
      problems.push(p);
    }
    const a = await prisma.assignment.create({
      data: {
        dayKey: day, campusId, batchId, originalCampusId: campusId, originalBatchId: batchId, title: `${RUN} ${day}`,
        problems: { create: problems.map((p, i) => ({ problemId: p.id, position: i + 1 })) },
      },
    });
    assignmentIds.push(a.id);
  }

  for (const k of ['onDay', 'late', 'early', 'own', 'mix', 'idle']) await makeStudent(k);
  await makeStudent('unreadable', { syncStatus: 'PROFILE_PRIVATE' });

  // onDay: solved Monday's and Tuesday's problems on those very days (Saran-shaped).
  for (const d of ['2099-08-03', '2099-08-04']) for (const n of [1, 2]) await submit('onDay', slug(d, n), d);
  // late: Monday's problems solved on Wednesday, nothing on the day (Kantu-shaped).
  for (const n of [1, 2]) await submit('late', slug('2099-08-03', n), '2099-08-05');
  // early: Friday's problems solved on Tuesday, before they are assigned.
  for (const n of [1, 2]) await submit('early', slug('2099-08-07', n), '2099-08-04');
  // own: three problems nobody assigned them.
  for (const n of [1, 2, 3]) await submit('own', `${RUN}-own-${n}`, '2099-08-04');
  // mix: Monday's pair on the day; Tuesday's first problem late; two own problems; noise that must not count.
  for (const n of [1, 2]) await submit('mix', slug('2099-08-03', n), '2099-08-03');
  await submit('mix', slug('2099-08-04', 1), '2099-08-05');
  await submit('mix', `${RUN}-own-a`, '2099-08-04');
  await submit('mix', `${RUN}-own-b`, '2099-08-05');
  await submit('mix', slug('2099-08-03', 1), '2099-08-05'); // the same problem again: still one problem
  await submit('mix', slug('2099-08-05', 1), '2099-08-05', 'ATTEMPTED_NOT_ACCEPTED'); // failed: ignored
  await submit('mix', `${RUN}-own-old`, '2099-07-30'); // last week: ignored
  await submit('mix', slug('2099-08-06', 1), '2099-08-06'); // after the end date: ignored
  // unreadable has submissions the tool must not show as numbers.
  await submit('unreadable', slug('2099-08-03', 1), '2099-08-03');

  // The per-day statuses the rollup stores: what the "Solved" column adds up (same-day credit only).
  await scoreDay('onDay', '2099-08-03', 2); await scoreDay('onDay', '2099-08-04', 2); await scoreDay('onDay', '2099-08-05', 0);
  for (const k of ['late', 'early', 'own', 'idle', 'unreadable']) for (const d of ['2099-08-03', '2099-08-04', '2099-08-05']) await scoreDay(k, d, 0);
  await scoreDay('mix', '2099-08-03', 2); await scoreDay('mix', '2099-08-04', 0); await scoreDay('mix', '2099-08-05', 0);
  // Creating an assignment writes a (zero-credit) status row for its day, so the days still ahead of the
  // End Date already exist for every student. The "assigned this week" set relies on that.
  for (const k of Object.keys(studentIds)) for (const d of ['2099-08-06', '2099-08-07']) await scoreDay(k, d, 0);
}, 120_000);

afterAll(async () => {
  const ids = Object.values(studentIds);
  await prisma.submission.deleteMany({ where: { studentId: { in: ids } } });
  await prisma.dailyProblemStatus.deleteMany({ where: { dailyStatus: { studentId: { in: ids } } } });
  await prisma.dailyStatus.deleteMany({ where: { studentId: { in: ids } } });
  await prisma.assignmentProblem.deleteMany({ where: { assignmentId: { in: assignmentIds } } });
  await prisma.assignment.deleteMany({ where: { id: { in: assignmentIds } } });
  await prisma.student.deleteMany({ where: { id: { in: ids } } });
  await prisma.problem.deleteMany({ where: { id: { in: Object.values(problemIds) } } });
  await prisma.batch.deleteMany({ where: { campusId } });
  await prisma.campus.deleteMany({ where: { id: campusId } });
  await prisma.$disconnect();
});

async function overview() {
  const r = await service.codingHoursOverview(admin, { campusId, from: WEEK_START, to: ASOF });
  const by = new Map(r.students.map((s) => [s.email.replace(`${RUN}-`, '').replace('@pr.invalid', ''), s]));
  return { r, by };
}

describe('Solved (selected dates): Total, Other day, Others, on a week-aligned range', () => {
  it('breaks every shape of student down correctly', async () => {
    const { by } = await overview();
    expect(by.get('onDay')!.practice).toEqual({ solvedAll: 4, solvedAssigned: 4, ownPractice: 0, solvedOnDay: 4, solvedOtherDay: 0 });
    expect(by.get('late')!.practice).toEqual({ solvedAll: 2, solvedAssigned: 2, ownPractice: 0, solvedOnDay: 0, solvedOtherDay: 2 });
    expect(by.get('early')!.practice).toEqual({ solvedAll: 2, solvedAssigned: 2, ownPractice: 0, solvedOnDay: 0, solvedOtherDay: 2 });
    expect(by.get('own')!.practice).toEqual({ solvedAll: 3, solvedAssigned: 0, ownPractice: 3, solvedOnDay: 0, solvedOtherDay: 0 });
    expect(by.get('idle')!.practice).toEqual({ solvedAll: 0, solvedAssigned: 0, ownPractice: 0, solvedOnDay: 0, solvedOtherDay: 0 });
    // mix: 2 on the day (Monday), 1 late (Tuesday's), 2 own. Failed / last-week / after-end-date / repeat do not count.
    expect(by.get('mix')!.practice).toEqual({ solvedAll: 5, solvedAssigned: 3, ownPractice: 2, solvedOnDay: 2, solvedOtherDay: 1 });
  });

  it('shows the Kantu shape: Weekly Solved is 0 while Total - Others is 2, and the gap is exactly "Other day"', async () => {
    const { by } = await overview();
    const late = by.get('late')!;
    expect(late.weekly.solved).toBe(0);
    expect(late.practice!.solvedAll - late.practice!.ownPractice).toBe(2);
    expect(late.practice!.solvedAll - late.practice!.ownPractice - late.weekly.solved).toBe(late.practice!.solvedOtherDay);
  });

  it('holds on EVERY row: Total = Solved + Other day + Others, and Total - Others = assigned problems solved', async () => {
    const { r } = await overview();
    expect(r.practice).toMatchObject({ from: WEEK_START, to: ASOF });
    let checked = 0;
    for (const s of r.students) {
      const p = s.practice;
      if (!p) continue;
      checked += 1;
      // the page's own columns, side by side (the Weekly range IS the practice week here)
      expect(p.solvedAll, s.email).toBe(s.weekly.solved + p.solvedOtherDay! + p.ownPractice);
      expect(p.solvedAll - p.ownPractice, s.email).toBe(p.solvedAssigned);
      expect(p.solvedOnDay, s.email).toBe(s.weekly.solved);
    }
    expect(checked).toBe(6);
  });

  it('an unreadable LeetCode profile is unknown (null), never zero', async () => {
    const { by } = await overview();
    expect(by.get('unreadable')!.practice).toBeNull();
    expect(by.get('unreadable')!.dataAvailable).toBe(false);
  });

  it('later in the week the same row still balances (an early solve stays "Other day" until its own day)', async () => {
    const r = await service.codingHoursOverview(admin, { campusId, from: WEEK_START, to: '2099-08-07' });
    const early = r.students.find((s) => s.email.includes('-early@'))!;
    expect(early.practice!.solvedAll).toBe(early.weekly.solved + early.practice!.solvedOtherDay! + early.practice!.ownPractice);
  });
});

/** The window is the dates selected on the page. It used to be Monday-to-End-Date of the End Date's week. */
async function over(from: string, to: string) {
  const r = await service.codingHoursOverview(admin, { campusId, from, to });
  const by = new Map(r.students.map((s) => [s.email.replace(`${RUN}-`, '').replace('@pr.invalid', ''), s]));
  return { r, by };
}

describe('the practice columns cover the dates selected, not "Monday of the End Date\'s week"', () => {
  it('reports the selected dates as its window', async () => {
    const { r } = await over('2099-08-04', '2099-08-05');
    expect(r.practice).toMatchObject({ from: '2099-08-04', to: '2099-08-05' });
  });

  it('a range that starts mid-week counts from its first day (Tue-Wed, not Mon-Wed)', async () => {
    const { by } = await over('2099-08-04', '2099-08-05');
    // onDay solved Monday's pair (outside the range) and Tuesday's pair (inside): only Tuesday's counts.
    expect(by.get('onDay')!.practice).toEqual({ solvedAll: 2, solvedAssigned: 2, ownPractice: 0, solvedOnDay: 2, solvedOtherDay: 0 });
    // late solved Monday's problems on Wednesday: inside the range, assigned (Monday is in the same week) but not on their day.
    expect(by.get('late')!.practice).toEqual({ solvedAll: 2, solvedAssigned: 2, ownPractice: 0, solvedOnDay: 0, solvedOtherDay: 2 });
  });

  it('THE BUG: a range ending on the first day of a week no longer collapses to that one day', async () => {
    // Thu 30 Jul -> Mon 3 Aug. The old window was Mon 3 Aug alone, so a student with work in Thu-Sun read 0.
    const { by } = await over('2099-07-30', '2099-08-03');
    expect(by.get('mix')!.practice).toEqual({ solvedAll: 3, solvedAssigned: 2, ownPractice: 1, solvedOnDay: 2, solvedOtherDay: 0 }); // 'own-old' on 30 Jul is inside
    expect(by.get('onDay')!.practice!.solvedAll).toBe(2); // Monday's pair, solved on Monday
    // and nothing is lost for a student who did nothing in the range
    expect(by.get('idle')!.practice).toEqual({ solvedAll: 0, solvedAssigned: 0, ownPractice: 0, solvedOnDay: 0, solvedOtherDay: 0 });
  });

  it('a single day is its own window', async () => {
    const { by } = await over('2099-08-04', '2099-08-04');
    expect(by.get('onDay')!.practice).toEqual({ solvedAll: 2, solvedAssigned: 2, ownPractice: 0, solvedOnDay: 2, solvedOtherDay: 0 });
    expect(by.get('own')!.practice).toEqual({ solvedAll: 3, solvedAssigned: 0, ownPractice: 3, solvedOnDay: 0, solvedOtherDay: 0 });
  });

  it('the identity holds on EVERY row for ranges of every shape: single day, mid-week, week-aligned, across weeks, past the data', async () => {
    const ranges: [string, string][] = [
      ['2099-08-03', '2099-08-03'], ['2099-08-04', '2099-08-04'], ['2099-08-03', '2099-08-05'], ['2099-08-04', '2099-08-05'],
      ['2099-08-05', '2099-08-07'], ['2099-07-30', '2099-08-03'], ['2099-07-27', '2099-08-07'], ['2099-08-01', '2099-08-09'],
    ];
    let rows = 0;
    for (const [from, to] of ranges) {
      const { r } = await over(from, to);
      for (const s of r.students) {
        const p = s.practice;
        if (!p) continue;
        rows += 1;
        const label = `${s.email} ${from}..${to}`;
        expect(p.solvedAll, label).toBe(s.weekly.solved + p.solvedOtherDay! + p.ownPractice);
        expect(p.solvedAll - p.ownPractice, label).toBe(p.solvedAssigned);
        expect(p.solvedOnDay, label).toBe(s.weekly.solved);
        expect(Math.min(p.solvedOnDay!, p.solvedOtherDay!, p.ownPractice), label).toBeGreaterThanOrEqual(0);
      }
    }
    expect(rows).toBe(ranges.length * 6);
  });

  it('a week-aligned range gives exactly what the old Monday-to-End-Date window gave', async () => {
    const { by } = await over(WEEK_START, ASOF);
    expect(by.get('mix')!.practice).toEqual({ solvedAll: 5, solvedAssigned: 3, ownPractice: 2, solvedOnDay: 2, solvedOtherDay: 1 });
    expect(by.get('late')!.practice).toEqual({ solvedAll: 2, solvedAssigned: 2, ownPractice: 0, solvedOnDay: 0, solvedOtherDay: 2 });
  });
});
