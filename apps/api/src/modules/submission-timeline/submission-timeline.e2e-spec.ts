/**
 * Submission timeline against a real database.
 *
 * The case it exists for (the requirement as stated): on one day a student submits Q1 at 10:01,
 * Q2 at 10:02 and Q3 at 10:02, all Medium; the screen must show the time between Q1 and Q2 and
 * between Q2 and Q3. It must also stay plain data: no flag, label, threshold or score anywhere.
 *
 * Fixtures live under a unique prefix, in a far-future window, and are removed in `afterAll`.
 */

import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SubmissionTimelineService } from './submission-timeline.service';
import { PaceService } from '../pace/pace.service';
import { ProgramTimeService } from '../../common/services/program-time.service';
import { ProviderProblemNotFoundError } from '../providers/provider.errors';

const prisma = new PrismaClient();
const RUN = `e2e-tl-${Date.now()}`;
const STAMP = Date.now().toString(36).toUpperCase();
const IST = '+05:30';
const DAY = '2099-09-02';
const OTHER_DAY = '2099-09-01';

const time = new ProgramTimeService({ program: { timezone: 'Asia/Kolkata' } } as never);
const lookups: string[] = [];
const provider = {
  fetchProblemMetadata: async (slug: string) => {
    lookups.push(slug);
    if (slug.includes('ghost')) throw new ProviderProblemNotFoundError(slug);
    return { difficulty: slug.includes('hard') ? 'HARD' : 'MEDIUM' };
  },
} as never;
const service = new SubmissionTimelineService(prisma as never, time, new PaceService(prisma as never, time, provider));

let campusId: string;
let studentId: string;
let otherStudentId: string;
const problemIds: string[] = [];
const extraStudents: string[] = [];
const assignmentIds: string[] = [];
let batchId: string;
let seq = 0;
const slug = (n: string) => `${RUN}-${n}`.toLowerCase();

const submit = (student: string, titleSlug: string, hms: string, ok = true, day = DAY) =>
  prisma.submission.create({
    data: {
      studentId: student, providerSubmissionId: `${RUN}-${++seq}`, titleSlug, title: `Title of ${titleSlug}`, language: 'python3',
      status: ok ? 'ACCEPTED' : 'ATTEMPTED_NOT_ACCEPTED', submittedAt: new Date(`${day}T${hms}${IST}`), dayKey: day,
    },
  });

beforeAll(async () => {
  campusId = (await prisma.campus.create({ data: { code: `TL${STAMP}`.slice(0, 10), name: `${RUN} campus`, codingHoursEnabled: true } })).id;
  batchId = (await prisma.batch.create({ data: { name: `${RUN} A`, code: 'A', campusId } })).id;
  const mk = async (key: string, synced: Date | null) =>
    (await prisma.student.create({
      data: {
        name: `${RUN} ${key}`, email: `${RUN}-${key}@tl.invalid`, leetcodeUsername: `${RUN}-${key}`, campusId, batchId, status: 'ACTIVE',
        ...(synced ? { syncState: { create: { status: 'OK', lastSyncedAt: synced } } } : {}),
      },
    })).id;
  studentId = await mk('main', new Date(`${DAY}T20:00:00${IST}`));
  otherStudentId = await mk('other', null);

  // q1, q2, q3 are in a Coding Hours set; the rest are the student's own practice.
  const assigned = [];
  for (const n of ['q1', 'q2', 'q3']) {
    const p = await prisma.problem.create({ data: { titleSlug: slug(n), title: n, difficulty: 'MEDIUM', url: `https://leetcode.com/problems/${slug(n)}/` } });
    problemIds.push(p.id); assigned.push(p);
  }
  const a = await prisma.assignment.create({
    data: {
      dayKey: DAY, campusId, batchId, originalCampusId: campusId, originalBatchId: batchId, title: `${RUN}`,
      problems: { create: assigned.map((p, i) => ({ problemId: p.id, position: i + 1 })) },
    },
  });
  assignmentIds.push(a.id);

  // The requirement's example: Q1 10:01:00, Q2 10:02:00, Q3 10:02:15, all Medium, all accepted.
  await submit(studentId, slug('q1'), '10:01:00');
  await submit(studentId, slug('q2'), '10:02:00');
  await submit(studentId, slug('q3'), '10:02:15');
  // Later: a failed attempt, then the accept; a hard own-practice problem; a problem LeetCode has never heard of.
  await submit(studentId, slug('own-a'), '11:00:00', false);
  await submit(studentId, slug('own-a'), '11:00:40');
  await submit(studentId, slug('own-hard'), '11:30:00');
  await submit(studentId, slug('ghost-x'), '11:30:00');
  // Same student, another day; another student, same day: neither may appear.
  await submit(studentId, slug('yesterday'), '09:00:00', true, OTHER_DAY);
  await submit(otherStudentId, slug('q1'), '10:01:30');
});

afterAll(async () => {
  const sids = [studentId, otherStudentId, ...extraStudents];
  await prisma.submission.deleteMany({ where: { studentId: { in: sids } } });
  await prisma.assignmentProblem.deleteMany({ where: { assignmentId: { in: assignmentIds } } });
  await prisma.assignment.deleteMany({ where: { id: { in: assignmentIds } } });
  await prisma.student.deleteMany({ where: { id: { in: sids } } });
  await prisma.problem.deleteMany({ where: { id: { in: problemIds } } });
  await prisma.problemDifficulty.deleteMany({ where: { titleSlug: { startsWith: RUN.toLowerCase() } } });
  await prisma.batch.deleteMany({ where: { id: batchId } });
  await prisma.campus.deleteMany({ where: { id: campusId } });
  await prisma.$disconnect();
});

describe('the requirement: Q1 10:01, Q2 10:02, Q3 10:02, all Medium', () => {
  it('shows the time between Q1 and Q2 (1m 00s) and between Q2 and Q3 (15s)', async () => {
    const t = await service.forStudentDay(studentId, DAY);
    const first3 = t.rows.slice(0, 3);
    expect(first3.map((r) => r.titleSlug)).toEqual([slug('q1'), slug('q2'), slug('q3')]);
    expect(first3.map((r) => r.gapSeconds)).toEqual([null, 60, 15]);
    expect(first3.map((r) => r.gapFromAcceptedSeconds)).toEqual([null, 60, 15]);
    expect(first3.map((r) => r.difficulty)).toEqual(['MEDIUM', 'MEDIUM', 'MEDIUM']);
    expect(first3.map((r) => r.accepted)).toEqual([true, true, true]);
  });

  it('gives the exact clock time of each, to the second', async () => {
    const t = await service.forStudentDay(studentId, DAY);
    expect(t.rows.slice(0, 3).map((r) => r.at)).toEqual([
      new Date(`${DAY}T10:01:00${IST}`).toISOString(),
      new Date(`${DAY}T10:02:00${IST}`).toISOString(),
      new Date(`${DAY}T10:02:15${IST}`).toISOString(),
    ]);
  });
});

describe('the rest of the day, in order', () => {
  it('lists every submission of that student on that day and nothing else', async () => {
    const t = await service.forStudentDay(studentId, DAY);
    expect(t.rows).toHaveLength(7);
    expect(t.summary).toEqual({ submissions: 7, accepted: 6 });
    expect(t.rows.map((r) => r.n)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(t.rows.some((r) => r.titleSlug === slug('yesterday'))).toBe(false); // another day
    expect(t.student.name).toBe(`${RUN} main`); // not the other student's submission at 10:01:30
  });

  it('counts a failed attempt in the plain gap but not in the gap between accepted ones', async () => {
    const t = await service.forStudentDay(studentId, DAY);
    const failed = t.rows[3]!; const accepted = t.rows[4]!;
    expect(failed.accepted).toBe(false);
    expect(failed.gapFromAcceptedSeconds).toBeNull();
    expect(accepted.gapSeconds).toBe(40);                              // 11:00:00 -> 11:00:40
    // q3 was accepted at 10:02:15; the accept at 11:00:40 is 58m 25s later
    expect(accepted.gapFromAcceptedSeconds).toBe(58 * 60 + 25);
  });

  it('marks which problems are in a Coding Hours set and which are the student\'s own', async () => {
    const t = await service.forStudentDay(studentId, DAY);
    expect(t.rows.map((r) => r.assigned)).toEqual([true, true, true, false, false, false, false]);
  });

  it('gets the difficulty of non-assigned problems from LeetCode, and shows unknown as unknown', async () => {
    const t = await service.forStudentDay(studentId, DAY);
    const bySlug = Object.fromEntries(t.rows.map((r) => [r.titleSlug, r.difficulty]));
    expect(bySlug[slug('own-hard')]).toBe('HARD');
    expect(bySlug[slug('own-a')]).toBe('MEDIUM');
    expect(bySlug[slug('ghost-x')]).toBeNull(); // not found on LeetCode: never guessed
  });

  it('keeps two submissions in the same second in a stable order, with a zero gap', async () => {
    const t = await service.forStudentDay(studentId, DAY);
    const same = t.rows.filter((r) => r.at === new Date(`${DAY}T11:30:00${IST}`).toISOString());
    expect(same).toHaveLength(2);
    expect(same[1]!.gapSeconds).toBe(0);
    const again = await service.forStudentDay(studentId, DAY);
    expect(again.rows.map((r) => r.titleSlug)).toEqual(t.rows.map((r) => r.titleSlug));
  });

  it('gives each submission a link, the language and a title', async () => {
    const [r] = (await service.forStudentDay(studentId, DAY)).rows;
    expect(r).toMatchObject({ url: `https://leetcode.com/problems/${slug('q1')}/`, language: 'python3', title: `Title of ${slug('q1')}` });
  });
});

describe('choosing the day', () => {
  it('defaults to the most recent day the student has submissions on', async () => {
    expect((await service.forStudentDay(studentId)).day).toBe(DAY);
  });

  it('offers recent days with submissions as quick links, newest first, with counts', async () => {
    // Real "recent" days: put two on a student, yesterday and the day before, plus one older than the window.
    const day = (offset: number) => time.addDays(time.today(), offset);
    const recentId = (await prisma.student.create({
      data: { name: `${RUN} recent`, email: `${RUN}-recent@tl.invalid`, leetcodeUsername: `${RUN}-recent`, campusId, batchId, status: 'ACTIVE' },
    })).id;
    extraStudents.push(recentId);
    for (const [d, ok] of [[day(-1), true], [day(-1), false], [day(-2), true], [day(-60), true]] as const) {
      await prisma.submission.create({
        data: {
          studentId: recentId, providerSubmissionId: `${RUN}-r${++seq}`, titleSlug: slug('recent'), title: 'recent',
          status: ok ? 'ACCEPTED' : 'ATTEMPTED_NOT_ACCEPTED', submittedAt: new Date(`${d}T12:00:00${IST}`), dayKey: d,
        },
      });
    }
    const t = await service.forStudentDay(recentId, day(-1));
    expect(t.recentDays.map((x) => [x.day, x.submissions, x.accepted])).toEqual([[day(-1), 2, 1], [day(-2), 1, 1]]);
    expect(t.recentDays.some((x) => x.day === day(-60))).toBe(false); // older than the window
  });

  it('answers a day with no submissions with an empty list, not an error', async () => {
    const t = await service.forStudentDay(studentId, '2099-09-05');
    expect(t.rows).toEqual([]);
    expect(t.summary).toEqual({ submissions: 0, accepted: 0 });
  });

  it('shows the other day\'s submissions when that day is asked for', async () => {
    const t = await service.forStudentDay(studentId, OTHER_DAY);
    expect(t.rows.map((r) => r.titleSlug)).toEqual([slug('yesterday')]);
  });

  it('says when the tool last read this student, or that it never has', async () => {
    expect((await service.forStudentDay(studentId, DAY)).lastSyncedAt).toBe(new Date(`${DAY}T20:00:00${IST}`).toISOString());
    expect((await service.forStudentDay(otherStudentId, DAY)).lastSyncedAt).toBeNull();
  });

  it('refuses a student that does not exist', async () => {
    await expect(service.forStudentDay('00000000-0000-4000-8000-000000000000', DAY)).rejects.toThrow(/not found/);
  });
});

describe('it is plain data', () => {
  it('carries no flag, label, threshold or score in what it returns', async () => {
    const t = await service.forStudentDay(studentId, DAY);
    expect(Object.keys(t).sort()).toEqual(['day', 'lastSyncedAt', 'rows', 'recentDays', 'student', 'summary'].sort());
    expect(Object.keys(t.rows[0]!).sort()).toEqual(
      ['accepted', 'assigned', 'at', 'difficulty', 'gapFromAcceptedSeconds', 'gapSeconds', 'language', 'n', 'title', 'titleSlug', 'url'].sort(),
    );
    expect(JSON.stringify(t).toLowerCase()).not.toMatch(/fast|slow|suspic|flag|score|tier|risk/);
  });

  it('writes nothing about the student: no pace flag is created by looking', async () => {
    const before = await prisma.paceFlag.count({ where: { studentId } });
    await service.forStudentDay(studentId, DAY);
    expect(await prisma.paceFlag.count({ where: { studentId } })).toBe(before);
  });
});
