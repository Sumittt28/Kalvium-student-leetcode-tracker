/**
 * The submission window, end to end against a real database.
 *
 * An assignment dated D (on or after `SUBMISSION_WINDOW_EFFECTIVE_DAY`) counts only
 * submissions made on D itself, India time: from 00:00:00 up to and including 23:59:59.999.
 * (It was 16:00 on D to 15:59:59 on D+1 until commit 9d608d5 made it the whole day, because
 * students are given problems in the morning and solve them that afternoon; this suite and the
 * independent SQL were still on the old rule, so they disagreed with the code.) These tests drive the
 * real `RollupService.recomputeDay` and read what it *stores* — the daily score, the
 * per-problem outcomes, the completion time — and then check Attempts Analysis against the
 * independent SQL the production smoke test uses, so the two cannot drift apart.
 *
 * Dated in 2099, after the cut-over and in a year the programme will never hold real data
 * for. The older rule has its own suites, dated before the cut-over.
 */

import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { RollupService } from './rollup.service';
import { ScoringConfigService } from './scoring-config.service';
import { StudentMetricsService } from './student-metrics.service';
import { BatchesService } from '../batches/batches.service';
import { CampusesService } from '../campuses/campuses.service';
import { MentorScopeService } from '../campuses/mentor-scope.service';
import { CampusAnalysisService } from '../analytics/campus-analysis.service';
import { PaceService } from '../pace/pace.service';
import { CampusAttemptsService } from '../analytics/campus-attempts.service';
import { AttemptsCheckService } from '../internal/attempts-check.service';
import { ProgramTimeService } from '../../common/services/program-time.service';
import { EnrolmentService } from '../../common/services/enrolment.service';

const prisma = new PrismaClient();
const RUN = `e2e-win-${Date.now()}`;
const CODE = `WN${Date.now().toString(36).toUpperCase()}`;

const D = '2099-03-10';
const D1 = '2099-03-11';
const PREV = '2099-03-09';
const ENROLLED = '2099-01-01';
const ist = (day: string, hhmm: string, seconds = '00'): Date => new Date(`${day}T${hhmm}:${seconds}+05:30`);

const time = new ProgramTimeService({ program: { timezone: 'Asia/Kolkata' } } as never);
const noCache = {
  get: async () => null, set: async () => undefined, del: async () => undefined,
  delByPrefix: async () => undefined, flush: async () => undefined,
} as never;
const scoringConfig = new ScoringConfigService(prisma as never);
const batches = new BatchesService(prisma as never, time, noCache);
const metrics = new StudentMetricsService(prisma as never, time, scoringConfig, batches);
const mentorScope = new MentorScopeService(prisma as never);
const campuses = new CampusesService(prisma as never, time, noCache, mentorScope);
const rollup = new RollupService(
  prisma as never, noCache, time, scoringConfig, metrics, batches, campuses,
  new EnrolmentService(prisma as never, time),
);
const campusAnalysis = new CampusAnalysisService(prisma as never, time, mentorScope, campuses, new PaceService(prisma as never, time, {} as never));
const attempts = new CampusAttemptsService(prisma as never, time, campusAnalysis);
const attemptsCheck = new AttemptsCheckService(prisma as never, campusAnalysis, attempts);

const slugs = [`${RUN}-p1`.toLowerCase(), `${RUN}-p2`.toLowerCase()];
const students: Record<string, string> = {};
const problemIds: string[] = [];
let campusId = '';
let batchId = '';
let assignmentId = '';
let seq = 0;

async function student(key: string): Promise<string> {
  const s = await prisma.student.create({
    data: {
      name: `${RUN} ${key}`, email: `${RUN}-${key}@window.invalid`, leetcodeUsername: `${RUN}-${key}`,
      campusId, batchId, status: 'ACTIVE', createdAt: ist(ENROLLED, '09:00'),
      campusHistory: { create: { toCampusId: campusId, effectiveFromDayKey: ENROLLED, source: 'MIGRATION' } },
      batchHistory: { create: { toBatchId: batchId, effectiveFromDayKey: ENROLLED, source: 'MIGRATION' } },
      syncState: { create: { status: 'OK', lastSyncedAt: ist(D1, '17:00') } },
    },
  });
  students[key] = s.id;
  return s.id;
}

async function sub(
  who: string, problem: 0 | 1, day: string, hhmm: string,
  status: 'ACCEPTED' | 'ATTEMPTED_NOT_ACCEPTED' = 'ACCEPTED', seconds = '00',
): Promise<void> {
  seq += 1;
  await prisma.submission.create({
    data: {
      studentId: students[who]!, problemId: problemIds[problem]!, providerSubmissionId: `${RUN}-${seq}`,
      titleSlug: slugs[problem]!, title: slugs[problem]!.toUpperCase(), status,
      submittedAt: ist(day, hhmm, seconds), dayKey: day, language: 'python3',
    },
  });
}

const result = (who: string) =>
  prisma.dailyStatus.findUniqueOrThrow({
    where: { studentId_dayKey: { studentId: students[who]!, dayKey: D } },
    include: { problemStatuses: { orderBy: { position: 'asc' } } },
  });

beforeAll(async () => {
  // Coding-Hours-enabled, so the service-vs-SQL cross-check below really covers THIS fixture; with the campus
  // disabled both sides saw zero rows and "agreed" without proving anything.
  campusId = (await prisma.campus.create({ data: { name: `${RUN} Campus`, code: CODE, codingHoursEnabled: true } })).id;
  batchId = (await prisma.batch.create({ data: { name: `${RUN} G1`, code: 'A', campusId } })).id;
  for (const slug of slugs) {
    problemIds.push(
      (await prisma.problem.create({
        data: { titleSlug: slug, title: slug.toUpperCase(), difficulty: 'EASY', url: `https://leetcode.com/problems/${slug}/` },
      })).id,
    );
  }
  assignmentId = (
    await prisma.assignment.create({
      data: {
        dayKey: D, campusId, batchId, originalCampusId: campusId, originalBatchId: batchId,
        title: `${RUN} ${D}`, createdAt: ist(PREV, '12:00'),
        problems: { create: problemIds.map((id, i) => ({ problemId: id, position: i + 1 })) },
      },
    })
  ).id;

  for (const k of ['inside', 'before', 'after', 'edgeStart', 'edgeEnd', 'failedThenOld', 'fast']) await student(k);

  // inside: both solved on the day, one in the morning and one in the evening.
  await sub('inside', 0, D, '10:00');
  await sub('inside', 1, D, '18:00');
  // before: solved the day before, including its very last second. Nothing counts for D.
  await sub('before', 0, PREV, '12:00');
  await sub('before', 1, PREV, '23:59', 'ACCEPTED', '59');
  // after: one inside, one only after the day has ended (the very first second of D+1).
  await sub('after', 0, D, '18:00');
  await sub('after', 1, D1, '00:00', 'ACCEPTED', '00');
  // edgeStart / edgeEnd: the first second of D counts, the last second of D counts; one second either side does not.
  await sub('edgeStart', 0, D, '00:00', 'ACCEPTED', '00');
  await sub('edgeStart', 1, PREV, '23:59', 'ACCEPTED', '59');
  await sub('edgeEnd', 0, D, '23:59', 'ACCEPTED', '59');
  await sub('edgeEnd', 1, D1, '00:00', 'ACCEPTED', '00');
  // failedThenOld: a wrong answer on the day, the accepted one the day before. Nothing is solved.
  await sub('failedThenOld', 0, D, '19:00', 'ATTEMPTED_NOT_ACCEPTED');
  await sub('failedThenOld', 0, PREV, '10:00', 'ACCEPTED');
  // fast: finishes both early in the morning: must outrank 'inside', who finishes in the evening.
  await sub('fast', 0, D, '09:05');
  await sub('fast', 1, D, '09:20');

  await rollup.recomputeDay(D);
});

afterAll(async () => {
  const ids = Object.values(students);
  await prisma.dailyProblemStatus.deleteMany({ where: { dailyStatus: { studentId: { in: ids } } } });
  await prisma.dailyStatus.deleteMany({ where: { studentId: { in: ids } } });
  await prisma.submission.deleteMany({ where: { studentId: { in: ids } } });
  await prisma.leaderboardEntry.deleteMany({ where: { studentId: { in: ids } } });
  await prisma.assignmentProblem.deleteMany({ where: { assignmentId } });
  await prisma.assignment.delete({ where: { id: assignmentId } });
  await prisma.student.deleteMany({ where: { id: { in: ids } } });
  await prisma.problem.deleteMany({ where: { id: { in: problemIds } } });
  await prisma.batch.deleteMany({ where: { campusId } });
  await prisma.campus.delete({ where: { id: campusId } });
  await prisma.$disconnect();
});

describe('what the rollup stores for a windowed day', () => {
  it('counts both solves made on the assignment day, morning and evening', async () => {
    const r = await result('inside');
    expect(r.solvedCount).toBe(2);
    expect(r.inWindowSolvedCount).toBe(2);
    expect(r.isPerfect).toBe(true);
  });

  it('counts nothing for solves made the day before, even one second before midnight', async () => {
    const r = await result('before');
    expect(r.solvedCount).toBe(0);
    expect(r.problemStatuses.map((p) => p.status)).toEqual(['NOT_ATTEMPTED', 'NOT_ATTEMPTED']);
    expect(r.problemStatuses.map((p) => p.attempts)).toEqual([0, 0]);
  });

  it('counts nothing for a solve that lands after the day has ended', async () => {
    const r = await result('after');
    expect(r.solvedCount).toBe(1);
    expect(r.problemStatuses.map((p) => p.status)).toEqual(['ACCEPTED', 'NOT_ATTEMPTED']);
  });

  it('honours the exact edges at the start: 00:00:00 on the day counts, 23:59:59 the day before does not', async () => {
    const r = await result('edgeStart');
    expect(r.problemStatuses.map((p) => p.status)).toEqual(['ACCEPTED', 'NOT_ATTEMPTED']);
  });

  it('honours the exact edges at the end: 23:59:59 on the day counts, 00:00:00 the next day does not', async () => {
    const r = await result('edgeEnd');
    expect(r.problemStatuses.map((p) => p.status)).toEqual(['ACCEPTED', 'NOT_ATTEMPTED']);
  });

  it('does not count an out-of-window success, but does count the in-window failure', async () => {
    const r = await result('failedThenOld');
    expect(r.solvedCount).toBe(0);
    expect(r.problemStatuses[0]).toMatchObject({ status: 'ATTEMPTED_NOT_ACCEPTED', attempts: 1 });
  });
});

describe('completion time is measured from when the assignment day opened (midnight)', () => {
  it('stores minutes since 00:00, so finishing earlier in the day is a smaller number', async () => {
    const fast = await result('fast');
    const inside = await result('inside');
    expect(fast.completionMinute).toBe(9 * 60 + 20); // 09:20 is 560 minutes after midnight
    expect(inside.completionMinute).toBe(18 * 60); // 18:00 is 1080 minutes after midnight
    expect(fast.completionMinute!).toBeLessThan(inside.completionMinute!);
  });

  it('shows the real clock time the student finished at', async () => {
    const inside = await result('inside');
    expect(time.localTime(inside.completedAt)).toBe('18:00');
  });
});

describe('Attempts Analysis agrees with the independent SQL on windowed days', () => {
  it('service and SQL give the same totals', async () => {
    const report = await attemptsCheck.report();
    expect(report.agree).toBe(true);
  });

  it('the SQL really uses the same window: a 16:00 start would disagree on a morning solve', async () => {
    // 'inside' solved problem 1 at 10:00: under the old 16:00 start that solve was not counted, so the
    // SQL's attempted-pair total would be lower than the service's. Agreement above is only possible
    // because both read the whole day.
    const report = await attemptsCheck.report();
    expect(report.service.attemptedPairs).toBe(report.independent.attemptedPairs);
    expect(report.service.attemptedPairs).toBeGreaterThan(0);
  });
});
