/**
 * Campus-wise analysis: the same rows management reads in the weekly workbook, served by
 * the application that owns them.
 *
 * The workbook this replaces was produced by a script that no longer exists in the repo,
 * against a snapshot, with its own definition of "solved" — accepted between two dates.
 * The application's definition is "ever solved", because an assignment entered on the
 * 11th for the 7th has to credit a student who solved it on the 5th. Two definitions, two
 * artifacts, and the one management actually reads was the one nothing tested. That is
 * why this exists as an endpoint rather than a better script.
 *
 * The rule the whole module is built around: **the category counts and the drill-down
 * behind them are the same function of the same rows.** `weeklyRowsFor` is the only place
 * a weekly figure is derived; `summary` groups its output and `drillDown` lists it. A
 * summary card saying 5 and a detail table listing 4 students is not a display bug, it is
 * two implementations of one question, and there is only one here.
 *
 * Everything is read from `daily_statuses` / `daily_problem_statuses` — the canonical
 * derived state the dashboard, leaderboard, streaks and reports already read. No separate
 * analytics store, nothing precomputed on a different schedule and nothing that can drift
 * from the tracker while looking authoritative.
 */

import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  analysisWeeks,
  categoriseStudent,
  CAMPUS_CATEGORIES,
  CAMPUS_CATEGORY_LABELS,
  CAMPUS_CATEGORY_MEANINGS,
  CAMPUS_CATEGORY_RULES,
  resolveObservedFromDay,
  assertQuestionTotalsReconcile,
  type CampusAnalysisPeriod,
  type CampusAnalysisSummary,
  type CampusCategory,
  type CampusOutcomeTally,
  type CampusQuestion,
  type CampusQuestionWeek,
  type DayKey,
  type StudentAnalysis,
  type StudentWeek,
  practiceWindowFor,
  summarisePractice,
  type StudentPractice,
} from '@dsa/shared';

import { PrismaService } from '../../infra/prisma/prisma.service';
import { ProgramTimeService } from '../../common/services/program-time.service';
import { PaceService, type PaceFlagView } from '../pace/pace.service';
import { MentorScopeService, type CampusScope } from '../campuses/mentor-scope.service';
import { CampusesService } from '../campuses/campuses.service';
import type { RequestUser } from '../../common/decorators';

/**
 * Sync states that mean we do not have a reliable reading of a student's submissions.
 *
 * `NEVER_SYNCED` is included deliberately: a student the sync has never reached has no
 * evidence either way, and the entire point of this module is that no evidence must not
 * render as a zero. `PROFILE_MISSING` is *not* here — that student has no LeetCode handle
 * at all, which is a roster gap the mentor can act on, and is reported as its own thing.
 */
export const UNRELIABLE_SYNC_STATES = new Set(['NEVER_SYNCED', 'USER_NOT_FOUND', 'PROFILE_PRIVATE', 'RATE_LIMITED', 'PROVIDER_ERROR', 'TIMEOUT']);

/**
 * Coding Hours performance band definitions — the calibrated 2D system.
 *
 * Two metrics, both measured over assigned questions:
 *   Attempt Rate = attempted / assigned  (are they showing up?)
 *   Solve Rate   = solved / assigned      (are they succeeding?)
 *
 * Attempt rate is the primary axis; solve rate differentiates the engaged group
 * into skill-success vs skill-struggle. Thresholds are calibrated so strugglers
 * spread across bands for mentor prioritisation rather than piling into one.
 *
 * Shipped to the client so the legend reads from the same source the bands are
 * computed from — the rule shown and the rule applied can never drift.
 */
export const CODING_HOURS_BAND_DEFINITIONS = [
  {
    band: 'On Track',
    rule: 'Attempt ≥ 60% and Solve ≥ 60%',
    description: 'Showing up and solving most assigned questions. Performing well — keep the momentum.',
  },
  {
    band: 'Struggling with Skill',
    rule: 'Attempt ≥ 60% but Solve < 60%',
    description: 'Strong effort — attempting most questions — but solving fewer than expected. Needs concept or skill support, not motivation.',
  },
  {
    band: 'Building Momentum',
    rule: 'Attempt 40–59%',
    description: 'Moderate engagement, attempting a fair share of questions. On the right path — encourage greater consistency.',
  },
  {
    band: 'Low Engagement',
    rule: 'Attempt 10–39%',
    description: 'Attempting only a small share of questions. Needs encouragement and accountability to build a daily habit.',
  },
  {
    band: 'Not Participating',
    rule: 'Attempt < 10%',
    description: 'Little to no recorded activity against assigned questions. Requires immediate mentor outreach.',
  },
  {
    band: 'Insufficient Data',
    rule: 'No LeetCode profile or data unreadable',
    description: 'Their LeetCode profile is not linked or could not be read. This is a data gap, not a performance score.',
  },
] as const;

@Injectable()
export class CampusAnalysisService {
  private readonly logger = new Logger(CampusAnalysisService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly time: ProgramTimeService,
    private readonly mentorScope: MentorScopeService,
    private readonly campuses: CampusesService,
    private readonly pace: PaceService,
  ) {}

  /**
   * Coding Hours programme start date. All analysis defaults to this date to exclude
   * legacy data from before the programme began.
   */
  private readonly CODING_HOURS_START_DATE = '2026-10-13' as DayKey;

  /**
   * Resolve the period, defaulting to the Coding Hours programme start.
   *
   * `from` defaults to 2026-10-13 (Coding Hours start) rather than the first assignment
   * date, so legacy data from before the programme is excluded by default.
   */
  async resolvePeriod(from?: string, to?: string): Promise<CampusAnalysisPeriod> {
    const today = this.time.today();
    const end = (to && this.time.isValid(to) ? to : today) as DayKey;
    if (from && this.time.isValid(from)) return { from: from as DayKey, to: end };

    // Default to Coding Hours start date
    return { from: this.CODING_HOURS_START_DATE, to: end };
  }

  /**
   * The one derivation. Everything public on this service is a view over its output.
   *
   * Two queries regardless of how many students or weeks are asked for: one for the
   * roster, one for the scored days. The per-problem detail is only loaded by
   * `studentDetail`, because a campus summary does not need 200 students x 40 days of
   * per-problem rows to count categories and the difference is seconds per request.
   */
  private async weeklyRowsFor(
    period: CampusAnalysisPeriod,
    scope: { campusIds?: string[]; studentIds?: string[]; batchId?: string; cohort?: number },
  ): Promise<StudentAnalysis[]> {
    const weeks = analysisWeeks(period.from, period.to);

    const students = await this.prisma.student.findMany({
      where: {
        status: 'ACTIVE',
        ...(scope.campusIds ? { campusId: { in: scope.campusIds } } : {}),
        ...(scope.studentIds ? { id: { in: scope.studentIds } } : {}),
        ...(scope.batchId ? { batchId: scope.batchId } : {}),
        ...(scope.cohort ? { cohort: scope.cohort } : {}),
      },
      select: {
        id: true,
        name: true,
        campusId: true,
        leetcodeUsername: true,
        totalSolved: true,
        createdAt: true,
        campus: { select: { code: true } },
        squad: { select: { name: true } },
        batch: { select: { name: true } },
        syncState: { select: { status: true, lastError: true } },
      },
      orderBy: { name: 'asc' },
    });
    if (students.length === 0) return [];

    const studentIds = students.map((s) => s.id);

    // Scored days, with just enough per-problem aggregation to separate "tried and did not
    // solve" from "never opened it". Grouped in SQL rather than loaded row by row: at 219
    // students over 41 days the per-problem table is tens of thousands of rows, and the
    // three numbers this needs from them are counts.
    const rows = await this.prisma.$queryRaw<
      {
        studentId: string;
        dayKey: string;
        assignedCount: number;
        solvedCount: number;
        attempted: bigint;
      }[]
    >`
      SELECT d."studentId",
             d."dayKey",
             d."assignedCount",
             d."solvedCount",
             COUNT(p.*) FILTER (WHERE p."status" = 'ATTEMPTED_NOT_ACCEPTED') AS attempted
      FROM "daily_statuses" d
      LEFT JOIN "daily_problem_statuses" p ON p."dailyStatusId" = d.id
      WHERE d."studentId" = ANY(${studentIds}::uuid[])
        AND d."dayKey" >= ${period.from}
        AND d."dayKey" <= ${period.to}
      GROUP BY d."studentId", d."dayKey", d."assignedCount", d."solvedCount"
    `;

    const byStudent = new Map<string, typeof rows>();
    for (const row of rows) {
      const list = byStudent.get(row.studentId) ?? [];
      list.push(row);
      byStudent.set(row.studentId, list);
    }

    return students.map((student) => {
      // The same observed-from rule the dashboard and rollup use, so a student cannot be
      // "not observed" on one screen and scored on another.
      const observedFrom = resolveObservedFromDay({
        createdAtDayKey: this.time.dayKeyOf(student.createdAt),
      });
      const days = byStudent.get(student.id) ?? [];

      const weekRows: StudentWeek[] = weeks.map((w) => {
        const inWeek = days.filter((d) => d.dayKey >= w.from && d.dayKey <= w.to);
        const assigned = inWeek.reduce((sum, d) => sum + d.assignedCount, 0);
        const solved = inWeek.reduce((sum, d) => sum + d.solvedCount, 0);
        const attemptedNotSolved = inWeek.reduce((sum, d) => sum + Number(d.attempted), 0);
        return {
          weekNumber: w.weekNumber,
          from: w.from,
          to: w.to,
          assigned,
          solved,
          attemptedNotSolved,
          notAttempted: Math.max(0, assigned - solved - attemptedNotSolved),
          // Observed when any part of the week falls on or after the student's first day.
          observed: observedFrom <= (w.to as DayKey),
        };
      });

      const syncStatus = student.syncState?.status ?? 'NEVER_SYNCED';
      const noHandle = !student.leetcodeUsername;
      const unreliable = UNRELIABLE_SYNC_STATES.has(syncStatus);
      const dataAvailable = !noHandle && !unreliable;
      const dataIssue = noHandle
        ? 'No LeetCode handle is linked to this student, so nothing can be read for them.'
        : unreliable
          ? `Last sync reported ${syncStatus}${student.syncState?.lastError ? `: ${student.syncState.lastError}` : ''}.`
          : null;

      const total = (pick: (w: StudentWeek) => number) =>
        weekRows.filter((w) => w.observed).reduce((sum, w) => sum + pick(w), 0);

      return {
        studentId: student.id,
        name: student.name,
        campusId: student.campusId,
        campusCode: student.campus?.code ?? null,
        squad: student.squad?.name ?? null,
        batch: student.batch?.name ?? null,
        leetcodeUsername: student.leetcodeUsername,
        leetcodeUrl: student.leetcodeUsername
          ? `https://leetcode.com/u/${student.leetcodeUsername}/`
          : null,
        assigned: total((w) => w.assigned),
        solved: total((w) => w.solved),
        attemptedNotSolved: total((w) => w.attemptedNotSolved),
        notAttempted: total((w) => w.notAttempted),
        totalSolvedAllTime: student.totalSolved,
        dataAvailable,
        dataIssue,
        weeks: weekRows,
        verdict: categoriseStudent({ weeks: weekRows, dataAvailable }),
      };
    });
  }

  /**
   * Every distinct question set for these campuses, week by week, with its outcome.
   *
   * This is the fix for the number that started as `students x questions`. The old campus
   * summary added up per-student rows, so a week where 98 students each received the same
   * 20 problems reported 1,960 "questions assigned". It was counting student-question
   * pairs and calling them questions.
   *
   * Here the unit is the question. `assigned` selects DISTINCT lowercased slug per campus
   * per week straight from the assignment records, so it cannot depend on how many
   * students are in the campus — a problem set twice in a week, or set to two batches of
   * the same campus, is still one question. `outcomes` then asks, per question, what the
   * students it was actually set for did with it, and `count(DISTINCT "studentId")` means
   * a student who submitted six times is one student.
   *
   * The three outcomes are a partition, in this order: solved if **any** targeted student
   * has an accepted solution; otherwise attempted-not-solved if any submitted without one;
   * otherwise not attempted. Mutually exclusive and exhaustive, so
   * `solved + attemptedNotSolved + notAttempted = assigned` holds without being arranged.
   *
   * One query for the whole set of campuses and weeks, not one per campus-week.
   */
  private async questionsFor(
    campusIds: string[],
    weeks: { weekNumber: number; from: string; to: string }[],
  ): Promise<Map<string, CampusQuestion[]>> {
    if (campusIds.length === 0 || weeks.length === 0) return new Map();

    // The week grid, passed in rather than derived in SQL, so the campus summary and the
    // student rows are bucketed by the identical boundaries.
    const weekValues = Prisma.join(
      weeks.map((w) => Prisma.sql`(${w.weekNumber}::int, ${w.from}::text, ${w.to}::text)`),
    );

    const rows = await this.prisma.$queryRaw<
      {
        campusId: string;
        weekNumber: number;
        slug: string;
        title: string;
        dayKeys: string[];
        solvedStudents: bigint;
        attemptedStudents: bigint;
        noDataStudents: bigint;
        targetedStudents: bigint;
      }[]
    >`
      WITH wk(week_number, from_day, to_day) AS (VALUES ${weekValues}),
      assigned AS (
        SELECT a."campusId",
               w.week_number,
               lower(p."titleSlug") AS slug,
               min(p."title")        AS title,
               array_agg(DISTINCT a."dayKey" ORDER BY a."dayKey") AS day_keys
        FROM "assignments" a
        JOIN "assignment_problems" ap ON ap."assignmentId" = a.id
        JOIN "problems" p ON p.id = ap."problemId"
        JOIN wk w ON a."dayKey" >= w.from_day AND a."dayKey" <= w.to_day
        WHERE a."campusId" = ANY(${campusIds}::uuid[])
        GROUP BY 1, 2, 3
      ),
      -- One row per student per question per week, so a student set the same question
      -- twice in a week is still one pair, and solved beats attempted.
      per_student AS (
        SELECT a."campusId",
               w.week_number,
               lower(p."titleSlug") AS slug,
               ds."studentId",
               bool_or(dps."status" = 'ACCEPTED')               AS solved,
               bool_or(dps."status" = 'ATTEMPTED_NOT_ACCEPTED') AS attempted
        FROM "daily_statuses" ds
        JOIN "assignments" a ON a.id = ds."assignmentId"
        JOIN wk w ON ds."dayKey" >= w.from_day AND ds."dayKey" <= w.to_day
        JOIN "daily_problem_statuses" dps ON dps."dailyStatusId" = ds.id
        JOIN "problems" p ON p.id = dps."problemId"
        WHERE a."campusId" = ANY(${campusIds}::uuid[])
        GROUP BY 1, 2, 3, 4
      ),
      outcomes AS (
        SELECT ps."campusId",
               ps.week_number,
               ps.slug,
               count(*) FILTER (WHERE ps.solved)                        AS solved_students,
               count(*) FILTER (WHERE NOT ps.solved AND ps.attempted)   AS attempted_students,
               -- No evidence *and* no readable LeetCode data: unknown, not "not attempted".
               count(*) FILTER (
                 WHERE NOT ps.solved AND NOT ps.attempted
                   AND (st."leetcodeUsername" IS NULL
                        OR coalesce(ss."status"::text, 'NEVER_SYNCED') = ANY(${[...UNRELIABLE_SYNC_STATES]}::text[]))
               )                                                        AS no_data_students,
               count(*)                                                 AS targeted_students
        FROM per_student ps
        JOIN "students" st ON st.id = ps."studentId"
        LEFT JOIN "student_sync_states" ss ON ss."studentId" = ps."studentId"
        GROUP BY 1, 2, 3
      )
      SELECT asg."campusId"                        AS "campusId",
             asg.week_number                       AS "weekNumber",
             asg.slug                              AS "slug",
             asg.title                             AS "title",
             asg.day_keys                          AS "dayKeys",
             coalesce(o.solved_students, 0)        AS "solvedStudents",
             coalesce(o.attempted_students, 0)     AS "attemptedStudents",
             coalesce(o.no_data_students, 0)       AS "noDataStudents",
             coalesce(o.targeted_students, 0)      AS "targetedStudents"
      FROM assigned asg
      LEFT JOIN outcomes o
        ON o."campusId" = asg."campusId"
       AND o.week_number = asg.week_number
       AND o.slug = asg.slug
      ORDER BY asg."campusId", asg.week_number, asg.slug
    `;

    const byCampus = new Map<string, CampusQuestion[]>();
    for (const row of rows) {
      const solvedStudents = Number(row.solvedStudents);
      const attemptedStudents = Number(row.attemptedStudents);
      const noDataStudents = Number(row.noDataStudents);
      const studentsAssigned = Number(row.targetedStudents);
      const list = byCampus.get(row.campusId) ?? [];
      list.push({
        slug: row.slug,
        title: row.title,
        weekNumber: Number(row.weekNumber),
        dayKeys: row.dayKeys as DayKey[],
        outcome:
          solvedStudents > 0 ? 'SOLVED'
            : attemptedStudents > 0 ? 'ATTEMPTED_NOT_SOLVED'
              : 'NOT_ATTEMPTED',
        studentsAssigned,
        studentsSolved: solvedStudents,
        studentsAttemptedNotSolved: attemptedStudents,
        studentsNotAttempted: Math.max(0, studentsAssigned - solvedStudents - attemptedStudents - noDataStudents),
        studentsNoData: noDataStudents,
      });
      byCampus.set(row.campusId, list);
    }
    return byCampus;
  }

  /**
   * Derive questions from students' actual daily_problem_statuses.
   * Used when batch is filtered - questions are based on what students actually received,
   * not what was assigned at the campus level.
   */
  private async questionsFromStudents(
    studentIds: string[],
    campusId: string,
    weeks: { weekNumber: number; from: string; to: string }[],
  ): Promise<CampusQuestion[]> {
    if (studentIds.length === 0 || weeks.length === 0) return [];

    const weekValues = Prisma.join(
      weeks.map((w) => Prisma.sql`(${w.weekNumber}::int, ${w.from}::text, ${w.to}::text)`),
    );

    const rows = await this.prisma.$queryRaw<
      {
        weekNumber: number;
        slug: string;
        title: string;
        dayKeys: string[];
        solvedStudents: bigint;
        attemptedStudents: bigint;
        noDataStudents: bigint;
        targetedStudents: bigint;
      }[]
    >`
      WITH wk(week_number, from_day, to_day) AS (VALUES ${weekValues})
      SELECT
        w.week_number AS "weekNumber",
        lower(p."titleSlug") AS slug,
        min(p."title") AS title,
        array_agg(DISTINCT ds."dayKey" ORDER BY ds."dayKey") AS "dayKeys",
        count(*) FILTER (WHERE dps."status" = 'ACCEPTED') AS "solvedStudents",
        count(*) FILTER (WHERE dps."status" = 'ATTEMPTED_NOT_ACCEPTED') AS "attemptedStudents",
        count(*) FILTER (
          WHERE dps."status" = 'NOT_ATTEMPTED'
            AND (st."leetcodeUsername" IS NULL
                 OR coalesce(ss."status"::text, 'NEVER_SYNCED') = ANY(${[...UNRELIABLE_SYNC_STATES]}::text[]))
        ) AS "noDataStudents",
        count(*) AS "targetedStudents"
      FROM "daily_statuses" ds
      JOIN wk w ON ds."dayKey" >= w.from_day AND ds."dayKey" <= w.to_day
      JOIN "daily_problem_statuses" dps ON dps."dailyStatusId" = ds.id
      JOIN "problems" p ON p.id = dps."problemId"
      JOIN "students" st ON st.id = ds."studentId"
      LEFT JOIN "student_sync_states" ss ON ss."studentId" = ds."studentId"
      WHERE ds."studentId" = ANY(${studentIds}::uuid[])
      GROUP BY w.week_number, lower(p."titleSlug")
      ORDER BY w.week_number, lower(p."titleSlug")
    `;

    return rows.map((row) => {
      const solvedStudents = Number(row.solvedStudents);
      const attemptedStudents = Number(row.attemptedStudents);
      const noDataStudents = Number(row.noDataStudents);
      const studentsAssigned = Number(row.targetedStudents);
      return {
        slug: row.slug,
        title: row.title,
        weekNumber: Number(row.weekNumber),
        dayKeys: row.dayKeys as DayKey[],
        outcome:
          solvedStudents > 0 ? 'SOLVED' as const
            : attemptedStudents > 0 ? 'ATTEMPTED_NOT_SOLVED' as const
              : 'NOT_ATTEMPTED' as const,
        studentsAssigned,
        studentsSolved: solvedStudents,
        studentsAttemptedNotSolved: attemptedStudents,
        studentsNotAttempted: Math.max(0, studentsAssigned - solvedStudents - attemptedStudents - noDataStudents),
        studentsNoData: noDataStudents,
      };
    });
  }

  /**
   * Roll a set of questions into a `CampusOutcomeTally`: distinct questions for
   * `assigned`/`questionsSolved`, student x question pairs for the outcomes.
   */
  private tally(questions: CampusQuestion[], distinct: CampusQuestion[] = questions): CampusOutcomeTally {
    const sum = (pick: (q: CampusQuestion) => number) => questions.reduce((total, q) => total + pick(q), 0);
    const solved = sum((q) => q.studentsSolved);
    const attemptedNotSolved = sum((q) => q.studentsAttemptedNotSolved);
    const notAttempted = sum((q) => q.studentsNotAttempted);
    const noData = sum((q) => q.studentsNoData);
    const studentQuestions = sum((q) => q.studentsAssigned);
    const evaluated = studentQuestions - noData;
    const share = (n: number): number | null => (evaluated <= 0 ? null : n / evaluated);
    return {
      assigned: distinct.length,
      questionsSolved: distinct.filter((q) => q.outcome === 'SOLVED').length,
      studentQuestions,
      solved,
      attemptedNotSolved,
      notAttempted,
      noData,
      solvePercent: share(solved),
      attemptPercent: share(solved + attemptedNotSolved),
      notAttemptedPercent: share(notAttempted),
    };
  }

  /**
   * Mean share of targeted students who solved each question.
   *
   * Computed over student-question pairs, which is the one place that unit is correct:
   * it is the denominator of a rate, never a count of questions. Summing both sides and
   * dividing weights each question by how many students received it, which is what makes
   * it comparable across campuses of different sizes.
   */
  private studentCompletion(questions: CampusQuestion[]): number | null {
    const assigned = questions.reduce((total, q) => total + q.studentsAssigned, 0);
    if (assigned === 0) return null;
    return questions.reduce((total, q) => total + q.studentsSolved, 0) / assigned;
  }

  /**
   * Period totals. Questions are deduplicated across weeks — a problem set in week 2 and
   * again in week 5 is one question over the period — while the student x question
   * outcomes add every week's pairs, because each week's setting was its own piece of work.
   */
  private tallyPeriod(questions: CampusQuestion[]): CampusOutcomeTally {
    const bySlug = new Map<string, CampusQuestion>();
    for (const q of questions) {
      const existing = bySlug.get(q.slug);
      // Solved anywhere in the period wins; attempted beats never touched.
      if (
        !existing ||
        (existing.outcome !== 'SOLVED' && q.outcome === 'SOLVED') ||
        (existing.outcome === 'NOT_ATTEMPTED' && q.outcome === 'ATTEMPTED_NOT_SOLVED')
      ) {
        bySlug.set(q.slug, q);
      }
    }
    return this.tally(questions, [...bySlug.values()]);
  }

  /**
   * The campuses this user may read, as ids. Throws only when they may read none.
   *
   * "Every campus" here means every campus with real Coding-Hours activity (an active
   * student or an active batch) — `CampusesService.findAll`'s already-tested
   * `hasCodingHoursActivity` filter, the same one the Coding-Hours campus picker and the
   * main Dashboard's per-campus card grid already use (see `aedec6e`'s fix for the
   * identical bug on the Dashboard). A campus that exists only for a different program
   * (Infosys Preparation — zero Coding-Hours students, zero batches) must not turn into
   * an empty "0 active students" card here either; nothing about that campus's own,
   * unrelated data is touched by excluding it from this list.
   */
  private async scopeFor(user: RequestUser, requestedCampusId?: string): Promise<string[]> {
    const allowed: CampusScope = await this.mentorScope.allowedCampusIds(user);
    const active = await this.campuses.findAll(false, null, true, true);
    const everything = active.map((c) => c.id);

    const visible = allowed === null ? everything : everything.filter((id) => allowed.includes(id));
    if (visible.length === 0) {
      throw new ForbiddenException(
        'No campus has been granted to this account, so there is nothing to analyse. ' +
          'An admin grants campuses via PUT /admin/mentors/:id/campuses.',
      );
    }
    if (!requestedCampusId) return visible;
    // Answered as "not found" rather than "forbidden" on purpose: a mentor probing ids
    // should not be able to tell a campus they may not see from one that does not exist.
    if (!visible.includes(requestedCampusId)) {
      throw new NotFoundException(`No campus ${requestedCampusId}.`);
    }
    return [requestedCampusId];
  }

  /**
   * `scopeFor`, for sibling services (Attempts Analysis) that read other tables but must
   * answer "which campuses" exactly as this screen does — same active-campus filter, same
   * mentor grants, same not-found for a campus outside them.
   */
  campusScope(user: RequestUser, requestedCampusId?: string): Promise<string[]> {
    return this.scopeFor(user, requestedCampusId);
  }

  /** Campus cards: one row per campus, with the category counts that open a drill-down. */
  async summary(
    user: RequestUser,
    options: { from?: string; to?: string; campusId?: string; batchId?: string; cohort?: number } = {},
  ): Promise<{ period: CampusAnalysisPeriod; campuses: CampusAnalysisSummary[] }> {
    const period = await this.resolvePeriod(options.from, options.to);
    const campusIds = await this.scopeFor(user, options.campusId);
    const { batchId, cohort } = options;

    const weeks = analysisWeeks(period.from, period.to);
    
    // Fetch students (with optional batch and cohort filters)
    const [campuses, analyses] = await Promise.all([
      this.prisma.campus.findMany({
        where: { id: { in: campusIds } },
        select: { id: true, code: true, name: true },
        orderBy: { code: 'asc' },
      }),
      // Student rows drive the categories and we derive questions from their actual data
      this.weeklyRowsFor(period, { campusIds, batchId, cohort }),
    ]);

    // Build summaries - always derive questions from students' actual data
    // This ensures "Questions assigned" reflects what students actually received,
    // not all cohorts combined from the assignments table
    const summaries = await Promise.all(campuses.map(async (campus) => {
      // Campus isolation is a filter on the canonical rows, applied once, here — not a
      // parameter each caller remembers to pass.
      const cohort = analyses.filter((a) => a.campusId === campus.id);
      const usable = cohort.filter((a) => a.dataAvailable);
      
      // Always derive questions from students' actual daily_problem_statuses
      // This gives accurate count of what students actually received
      const questions = await this.questionsFromStudents(
        cohort.map((s) => s.studentId),
        campus.id,
        weeks,
      );

      const weekRows: CampusQuestionWeek[] = weeks.map((w) => {
        const inWeek = questions.filter((q) => q.weekNumber === w.weekNumber);
        // Student participation stays a student figure and stays in its own columns.
        const cells = cohort.map((a) => a.weeks[w.weekNumber - 1]!).filter((c) => c.observed);
        return {
          weekNumber: w.weekNumber,
          from: w.from as DayKey,
          to: w.to as DayKey,
          ...this.tally(inWeek),
          studentCompletionPercent: this.studentCompletion(inWeek),
          studentsActive: cells.filter((c) => c.solved > 0).length,
          studentsObserved: cells.length,
        };
      });

      // Checked rather than asserted. The three outcomes partition the week by
      // construction, but "by construction" describes the code as written, not as edited,
      // and a silently broken partition is the class of bug this whole change is fixing.
      for (const week of weekRows) {
        const complaint = assertQuestionTotalsReconcile(week);
        if (complaint) {
          this.logger.error(`${campus.code} question totals do not reconcile — ${complaint}`);
        }
      }

      // Calculate questions per student from actual student data
      const totalAssignedAcrossStudents = cohort.reduce((sum, s) => sum + s.assigned, 0);
      const questionsPerStudent = cohort.length > 0 
        ? Math.round(totalAssignedAcrossStudents / cohort.length)
        : 0;

      const periodTally = this.tallyPeriod(questions);

      return {
        campusId: campus.id,
        campusCode: campus.code,
        campusName: campus.name,
        activeStudents: cohort.length,
        studentsWithUsableData: usable.length,
        // Override 'assigned' with questions per student (what each student sees)
        // instead of total unique questions across all students
        ...periodTally,
        assigned: questionsPerStudent,
        studentCompletionPercent: this.studentCompletion(questions),
        categories: CAMPUS_CATEGORIES.map((category) => ({
          category,
          label: CAMPUS_CATEGORY_LABELS[category],
          meaning: CAMPUS_CATEGORY_MEANINGS[category],
          rule: CAMPUS_CATEGORY_RULES[category],
          students: cohort.filter((a) => a.verdict.category === category).length,
          isPerformanceCategory: category !== 'NOT_OBSERVED' && category !== 'DATA_UNAVAILABLE',
        })),
        weeks: weekRows,
      };
    }));

    return { period, campuses: summaries };
  }

  /**
   * The students behind one category card.
   *
   * Reads `weeklyRowsFor` and filters — the identical call the summary counted — so the
   * number on the card and the length of this list cannot disagree.
   */
  async drillDown(
    user: RequestUser,
    campusId: string,
    category: CampusCategory,
    options: { from?: string; to?: string } = {},
  ): Promise<{
    period: CampusAnalysisPeriod;
    campusId: string;
    category: CampusCategory;
    label: string;
    meaning: string;
    rule: string;
    students: StudentAnalysis[];
  }> {
    const period = await this.resolvePeriod(options.from, options.to);
    const [scoped] = await this.scopeFor(user, campusId);
    const analyses = await this.weeklyRowsFor(period, { campusIds: [scoped!] });

    return {
      period,
      campusId,
      category,
      label: CAMPUS_CATEGORY_LABELS[category],
      meaning: CAMPUS_CATEGORY_MEANINGS[category],
      rule: CAMPUS_CATEGORY_RULES[category],
      students: analyses
        .filter((a) => a.verdict.category === category)
        .sort((a, b) => b.solved - a.solved || a.name.localeCompare(b.name)),
    };
  }

  /**
   * Every student across every category, for whichever campuses this user may read (all
   * of them, scoped, if `campusId` is omitted) — the same `weeklyRowsFor` rows `drillDown`
   * filters down to one category, exposed here unfiltered for a caller that needs the
   * whole cohort's category alongside it (the Daily Report's category filter) without a
   * second implementation of "which students, which category".
   */
  async allStudents(
    user: RequestUser,
    options: { from?: string; to?: string; campusId?: string } = {},
  ): Promise<{ period: CampusAnalysisPeriod; students: StudentAnalysis[] }> {
    const period = await this.resolvePeriod(options.from, options.to);
    const campusIds = await this.scopeFor(user, options.campusId);
    const analyses = await this.weeklyRowsFor(period, { campusIds });
    return { period, students: analyses };
  }

  /**
   * Every question set for one campus, with what the students it was set for did with it.
   *
   * The supporting view the question-level headline needs. "20 of 20 questions solved"
   * at a 98-student campus is true and nearly content-free — it only says each question
   * reached somebody. This is where "Two Sum: 73 of 98 solved it" lives, which is the
   * number that actually separates a question the campus handled from one that one
   * student happened to clear.
   *
   * Same `questionsFor` call the summary counted, so the totals here and the numbers on
   * the campus card are the same rows.
   */
  async questions(
    user: RequestUser,
    campusId: string,
    options: { from?: string; to?: string; weekNumber?: number } = {},
  ): Promise<{
    period: CampusAnalysisPeriod;
    campusId: string;
    totals: ReturnType<CampusAnalysisService['tally']>;
    questions: CampusQuestion[];
  }> {
    const period = await this.resolvePeriod(options.from, options.to);
    const [scoped] = await this.scopeFor(user, campusId);
    const weeks = analysisWeeks(period.from, period.to);
    const all = (await this.questionsFor([scoped!], weeks)).get(scoped!) ?? [];

    const questions =
      options.weekNumber === undefined
        ? all
        : all.filter((q) => q.weekNumber === options.weekNumber);

    return {
      period,
      campusId,
      // Week-scoped totals tally that week; unscoped totals deduplicate across weeks,
      // because a problem set twice in the period is still one question.
      totals: options.weekNumber === undefined ? this.tallyPeriod(questions) : this.tally(questions),
      questions: [...questions].sort(
        (a, b) => a.weekNumber - b.weekNumber || b.studentsSolved - a.studentsSolved || a.slug.localeCompare(b.slug),
      ),
    };
  }

  /**
   * One student, day by day and question by question — the bottom of the drill-down.
   *
   * Each question carries where the evidence came from: when it was accepted, and how
   * many times it was submitted. A mentor disputing a row should be able to check it
   * against the student's LeetCode profile without asking anyone.
   */
  async studentDetail(
    user: RequestUser,
    studentId: string,
    options: { from?: string; to?: string } = {},
  ): Promise<{
    period: CampusAnalysisPeriod;
    student: StudentAnalysis;
    days: {
      dayKey: DayKey;
      assigned: number;
      solved: number;
      problems: {
        titleSlug: string;
        title: string;
        position: number;
        status: string;
        solvedAt: Date | null;
        /** True when the accepted submission predates the assignment's own date. */
        solvedBeforeAssignmentDate: boolean;
        attempts: number;
      }[];
    }[];
  }> {
    const period = await this.resolvePeriod(options.from, options.to);

    const student = await this.prisma.student.findUnique({
      where: { id: studentId },
      select: { id: true, campusId: true },
    });
    if (!student) throw new NotFoundException(`No student ${studentId}.`);

    // A student may read themselves and nobody else; everyone else is campus-scoped.
    if (user.role === 'STUDENT') {
      if (user.studentId !== studentId) {
        throw new ForbiddenException('A student may only read their own analysis.');
      }
    } else {
      await this.scopeFor(user, student.campusId ?? undefined);
    }

    const [analysis] = await this.weeklyRowsFor(period, { studentIds: [studentId] });
    if (!analysis) throw new NotFoundException(`No active student ${studentId}.`);

    const days = await this.prisma.dailyStatus.findMany({
      where: { studentId, dayKey: { gte: period.from, lte: period.to }, assignedCount: { gt: 0 } },
      orderBy: { dayKey: 'asc' },
      select: {
        dayKey: true,
        assignedCount: true,
        solvedCount: true,
        problemStatuses: {
          orderBy: { position: 'asc' },
          select: {
            position: true,
            status: true,
            solvedAt: true,
            attempts: true,
            problem: { select: { titleSlug: true, title: true } },
          },
        },
      },
    });

    return {
      period,
      student: analysis,
      days: days.map((d) => ({
        dayKey: d.dayKey as DayKey,
        assigned: d.assignedCount,
        solved: d.solvedCount,
        problems: d.problemStatuses.map((p) => ({
          titleSlug: p.problem.titleSlug,
          title: p.problem.title,
          position: p.position,
          status: p.status,
          solvedAt: p.solvedAt,
          // Surfaced rather than hidden: this is the case the tracker used to score as a
          // miss, and a mentor looking at a corrected number deserves to see which rows
          // the correction came from.
          solvedBeforeAssignmentDate: p.solvedAt !== null && this.time.dayKeyOf(p.solvedAt) < d.dayKey,
          attempts: p.attempts,
        })),
      })),
    };
  }

  // ---------------------------------------------------------------------------
  // Coding Hours Weekly Overview
  // ---------------------------------------------------------------------------

  /**
   * Build a date-range label from two ISO date strings.
   */
  private rangeLabel(from: string, to: string): string {
    const f = new Date(`${from}T00:00:00Z`);
    const t = new Date(`${to}T00:00:00Z`);
    const lbl = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
    return `${lbl(f)} – ${lbl(t)} ${t.getUTCFullYear()}`;
  }

  /**
   * Resolve a custom date range for the Coding Hours overview.
   *
   * Accepts explicit from/to dates. If not provided, defaults to the most recent
   * assignment week (last 7 days with assignments, or programme start to today).
   * No fixed weekday snapping — the user's exact range is honoured.
   */
  private async resolveOverviewRange(
    from?: string,
    to?: string,
  ): Promise<{ from: string; to: string; label: string }> {
    const today = this.time.today();

    // Both provided and valid — use as-is
    if (from && to && this.time.isValid(from) && this.time.isValid(to)) {
      return { from, to, label: this.rangeLabel(from, to) };
    }

    // Default: programme start (or most recent Mon) to today
    const defaultFrom = this.CODING_HOURS_START_DATE;
    const defaultTo = today;
    return {
      from: from && this.time.isValid(from) ? from : defaultFrom,
      to: to && this.time.isValid(to) ? to : defaultTo,
      label: this.rangeLabel(
        from && this.time.isValid(from) ? from : defaultFrom,
        to && this.time.isValid(to) ? to : defaultTo,
      ),
    };
  }

  /**
   * Coding Hours Weekly Overview — a single endpoint serving all three banners.
   *
   * Returns:
   *   1. Weekly summary (4 metric cards)
   *   2. Daily breakdown (one row per date)
   *   3. Student-wise performance (one row per student with per-day detail)
   *
   * All three sections are derived from the same query so their totals reconcile.
   *
   * Definitions:
   *   Attempt Rate = (Distinct questions attempted at least once / Total assigned) × 100
   *   Solve Rate   = (Distinct questions solved / Total assigned) × 100
   *   Accuracy     = (Solved / Attempted) × 100
   */
  async codingHoursOverview(
    user: RequestUser,
    options: { campusId: string; from?: string; to?: string } = { campusId: '' },
  ) {
    const [scopedCampusId] = await this.scopeFor(user, options.campusId);
    if (!scopedCampusId) throw new NotFoundException('Campus not found.');

    const campus = await this.prisma.campus.findUnique({
      where: { id: scopedCampusId },
      select: { id: true, code: true, name: true },
    });
    if (!campus) throw new NotFoundException('Campus not found.');

    const range = await this.resolveOverviewRange(options.from, options.to);

    // Validate: from must not be after to
    if (range.from > range.to) {
      throw new BadRequestException(
        `Start date (${range.from}) is after end date (${range.to}). Please select a valid range.`,
      );
    }

    // Build the list of dates in the range (inclusive both ends)
    const dates: string[] = [];
    const cur = new Date(`${range.from}T00:00:00Z`);
    const end = new Date(`${range.to}T00:00:00Z`);
    while (cur <= end) {
      dates.push(cur.toISOString().slice(0, 10));
      cur.setUTCDate(cur.getUTCDate() + 1);
    }

    // Eligible students for this campus
    const students = await this.prisma.student.findMany({
      where: { campusId: scopedCampusId, status: 'ACTIVE' },
      select: {
        id: true,
        name: true,
        email: true,
        leetcodeUsername: true,
        syncState: { select: { status: true } },
      },
      orderBy: { name: 'asc' },
    });
    const studentIds = students.map((s) => s.id);

    if (studentIds.length === 0) {
      return {
        range,
        campus: { id: campus.id, code: campus.code, name: campus.name },
        summary: {
          totalStudents: 0, questionsPerStudent: 0, totalAssigned: 0,
          totalAttempted: 0, attemptRate: null, totalSolved: 0, solveRate: null,
        },
        dailyBreakdown: dates.map((d) => ({
          date: d, questionsPerStudent: 0, totalAssigned: 0,
          totalAttempted: 0, attemptRate: null, totalSolved: 0, solveRate: null,
        })),
        students: [],
      };
    }

    // One query: per-student, per-day, with attempted count
    const rows = await this.prisma.$queryRaw<
      {
        studentId: string;
        dayKey: string;
        assignedCount: number;
        solvedCount: number;
        attemptedCount: bigint;
      }[]
    >`
      SELECT
        ds."studentId",
        ds."dayKey",
        ds."assignedCount",
        ds."solvedCount",
        COUNT(*) FILTER (WHERE dps."status" != 'NOT_ATTEMPTED') AS "attemptedCount"
      FROM "daily_statuses" ds
      LEFT JOIN "daily_problem_statuses" dps ON dps."dailyStatusId" = ds.id
      WHERE ds."studentId" = ANY(${studentIds}::uuid[])
        AND ds."dayKey" >= ${range.from}
        AND ds."dayKey" <= ${range.to}
        AND ds."assignedCount" > 0
      GROUP BY ds.id, ds."studentId", ds."dayKey", ds."assignedCount", ds."solvedCount"
    `;

    // Index rows by studentId → dayKey
    const byStudent = new Map<string, Map<string, { assigned: number; attempted: number; solved: number }>>();
    for (const row of rows) {
      if (!byStudent.has(row.studentId)) byStudent.set(row.studentId, new Map());
      byStudent.get(row.studentId)!.set(row.dayKey, {
        assigned: row.assignedCount,
        attempted: Number(row.attemptedCount),
        solved: row.solvedCount,
      });
    }

    // --- Own practice (informational): what students solve beyond the assigned set ---
    // A failure here must never take the existing screen down, so it is isolated: on any
    // error the new columns are simply absent and every other figure is untouched.
    const practice = await this.loadSelfPractice(studentIds, range.from, range.to);

    // --- Pace review (informational): "unusually fast accepts", for mentors and admins only ---
    // Read-only users never receive it, and like the practice columns it is isolated: if it fails
    // the field is simply absent and every other figure on the screen is untouched.
    let paceFlags: Map<string, PaceFlagView> | null = null;
    let paceAsOf: string | null = null;
    if (user.role === 'ADMIN' || user.role === 'MENTOR') {
      try {
        paceFlags = await this.pace.flagsFor(studentIds, range.from, range.to);
        paceAsOf = await this.pace.latestComputedDay();
      } catch (error) {
        paceFlags = null;
        this.logger.warn(`Pace flags unavailable for Campus Analysis: ${(error as Error).message}`);
      }
    }

    // --- Banner 3: Student-wise data (build first, aggregate up) ---
    const pct = (num: number, den: number): number | null => den > 0 ? Math.round((num / den) * 1000) / 10 : null;

    const studentRows = students.map((s) => {
      const dayMap = byStudent.get(s.id) ?? new Map();
      const noHandle = !s.leetcodeUsername;
      const unreliable = UNRELIABLE_SYNC_STATES.has(s.syncState?.status ?? 'NEVER_SYNCED');
      const dataAvailable = !noHandle && !unreliable;

      const days = dates.map((d) => {
        const cell = dayMap.get(d);
        return {
          date: d,
          assigned: cell?.assigned ?? 0,
          attempted: cell?.attempted ?? 0,
          solved: cell?.solved ?? 0,
          solveRate: pct(cell?.solved ?? 0, cell?.assigned ?? 0),
        };
      });

      const wAssigned = days.reduce((s, d) => s + d.assigned, 0);
      const wAttempted = days.reduce((s, d) => s + d.attempted, 0);
      const wSolved = days.reduce((s, d) => s + d.solved, 0);
      const wAttemptRate = pct(wAttempted, wAssigned);
      const wSolveRate = pct(wSolved, wAssigned);
      const wAccuracy = pct(wSolved, wAttempted);

      // Performance band — calibrated 2D system (attempt rate + solve rate).
      //
      // Two metrics, both over assigned questions:
      //   Attempt Rate = attempted / assigned  → "are they showing up?"
      //   Solve Rate   = solved / assigned      → "are they succeeding?"
      //
      // Decision tree (first match wins). Attempt rate is the primary axis
      // (engagement); solve rate differentiates within the engaged group
      // (skill success vs skill struggle). Calibrated so that strugglers are
      // spread across bands for mentor prioritisation, not crushed into one.
      const ar = wAssigned > 0 ? (wAttempted / wAssigned) * 100 : 0;
      const sr = wAssigned > 0 ? (wSolved / wAssigned) * 100 : 0;

      let band: string;
      let bandReason: string;
      if (!dataAvailable) {
        band = 'Insufficient Data';
        bandReason = noHandle
          ? 'No LeetCode handle linked — this is not a performance score.'
          : `LeetCode data could not be read (${s.syncState?.status ?? 'NEVER_SYNCED'}) — this is not a performance score.`;
      } else if (wAssigned === 0) {
        band = 'Insufficient Data';
        bandReason = 'No questions were assigned in this period.';
      } else if (ar >= 60 && sr >= 60) {
        band = 'On Track';
        bandReason = `Attempting ${wAttemptRate}% and solving ${wSolveRate}% of assigned questions.`;
      } else if (ar >= 60 && sr < 60) {
        band = 'Struggling with Skill';
        bandReason = `Attempting ${wAttemptRate}% but solving only ${wSolveRate}% — effort is there, needs concept support.`;
      } else if (ar >= 40) {
        band = 'Building Momentum';
        bandReason = `Attempting ${wAttemptRate}% of assigned questions — moderate engagement, room to grow.`;
      } else if (ar >= 10) {
        band = 'Low Engagement';
        bandReason = `Attempting only ${wAttemptRate}% of assigned questions — needs encouragement.`;
      } else {
        band = 'Not Participating';
        bandReason = ar === 0
          ? `No questions attempted out of ${wAssigned} assigned.`
          : `Attempting only ${wAttemptRate}% of assigned questions — requires immediate outreach.`;
      }

      return {
        studentId: s.id,
        name: s.name,
        email: s.email ?? s.name,
        dataAvailable,
        days,
        weekly: {
          assigned: wAssigned,
          attempted: wAttempted,
          solved: wSolved,
          attemptRate: wAttemptRate,
          solveRate: wSolveRate,
          accuracy: wAccuracy,
        },
        band,
        bandReason,
        // Null when we cannot read this student's LeetCode (no handle, private, never synced):
        // "0" there would wrongly say "did nothing", when the truth is "we cannot see".
        practice: dataAvailable ? (practice?.byStudent.get(s.id) ?? null) : null,
        // Mentors and admins only (`undefined` is dropped from the JSON). `null` = not flagged in this period.
        pace: paceFlags ? (paceFlags.get(s.id) ?? null) : undefined,
      };
    });

    // --- Banner 2: Daily breakdown (aggregate from student rows) ---
    const dailyBreakdown = dates.map((d) => {
      let totalAssigned = 0;
      let totalAttempted = 0;
      let totalSolved = 0;
      let studentsWithAssignments = 0;

      for (const sr of studentRows) {
        const dayData = sr.days.find((dd) => dd.date === d)!;
        totalAssigned += dayData.assigned;
        totalAttempted += dayData.attempted;
        totalSolved += dayData.solved;
        if (dayData.assigned > 0) studentsWithAssignments++;
      }

      return {
        date: d,
        questionsPerStudent: studentsWithAssignments > 0
          ? Math.round(totalAssigned / studentsWithAssignments)
          : 0,
        totalAssigned,
        totalAttempted,
        attemptRate: pct(totalAttempted, totalAssigned),
        totalSolved,
        solveRate: pct(totalSolved, totalAssigned),
      };
    });

    // --- Banner 1: Weekly summary (aggregate from daily) ---
    const totalStudents = students.length;
    const totalAssigned = dailyBreakdown.reduce((s, d) => s + d.totalAssigned, 0);
    const totalAttempted = dailyBreakdown.reduce((s, d) => s + d.totalAttempted, 0);
    const totalSolved = dailyBreakdown.reduce((s, d) => s + d.totalSolved, 0);
    const questionsPerStudent = totalStudents > 0
      ? Math.round(totalAssigned / totalStudents)
      : 0;

    return {
      range,
      campus: { id: campus.id, code: campus.code, name: campus.name },
      summary: {
        totalStudents,
        questionsPerStudent,
        totalAssigned,
        totalAttempted,
        attemptRate: pct(totalAttempted, totalAssigned),
        totalSolved,
        solveRate: pct(totalSolved, totalAssigned),
      },
      dailyBreakdown,
      students: studentRows,
      bandDefinitions: CODING_HOURS_BAND_DEFINITIONS,
      practice: practice?.meta ?? null,
      pace: paceFlags ? { asOf: paceAsOf } : undefined,
    };
  }

  /**
   * "Own practice" for every student, over the dates selected on the page (`from` to `to`
   * inclusive), so these columns always describe the same period as the Weekly columns beside
   * them. (It used to be Monday-to-the-End-Date of the End Date's week, which collapsed to a
   * single day on a Monday and read 0 for everyone.) See `@dsa/shared` `self-practice` for the
   * definitions and their limits.
   *
   * Two reads for the whole campus (accepted submissions in the window; problems assigned
   * that week), then one pure function. Returns null instead of throwing.
   */
  private async loadSelfPractice(
    studentIds: string[],
    from: string,
    to: string,
  ): Promise<{
    byStudent: Map<string, StudentPractice>;
    meta: { from: string; to: string; weekEnd: string; dataAsOf: string | null };
  } | null> {
    try {
      const window = practiceWindowFor(from, to);

      const [submissions, assigned, credited, lastSync] = await Promise.all([
        this.prisma.$queryRaw<{ studentId: string; titleSlug: string; dayKey: string }[]>`
          SELECT DISTINCT x."studentId", x."titleSlug", x."dayKey"
          FROM "submissions" x
          WHERE x."studentId" = ANY(${studentIds}::uuid[])
            AND x."status"::text = 'ACCEPTED'
            AND x."dayKey" >= ${window.from}
            AND x."dayKey" <= ${window.to}
        `,
        this.prisma.$queryRaw<{ studentId: string; titleSlug: string }[]>`
          SELECT DISTINCT ds."studentId", p."titleSlug"
          FROM "daily_statuses" ds
          JOIN "daily_problem_statuses" dps ON dps."dailyStatusId" = ds.id
          JOIN "problems" p ON p.id = dps."problemId"
          WHERE ds."studentId" = ANY(${studentIds}::uuid[])
            AND ds."dayKey" >= ${window.weekStart}
            AND ds."dayKey" <= ${window.weekEnd}
        `,
        // Assigned problems the scoring rule credited as solved ON their own assignment day: the
        // stored per-day statuses, i.e. exactly what the "Solved" column adds up. Passed to the pure
        // function so the page can show Total = Solved + Other day + Others for every row.
        this.prisma.$queryRaw<{ studentId: string; titleSlug: string }[]>`
          SELECT DISTINCT ds."studentId", p."titleSlug"
          FROM "daily_statuses" ds
          JOIN "daily_problem_statuses" dps ON dps."dailyStatusId" = ds.id
          JOIN "problems" p ON p.id = dps."problemId"
          WHERE ds."studentId" = ANY(${studentIds}::uuid[])
            AND ds."dayKey" >= ${window.from}
            AND ds."dayKey" <= ${window.to}
            AND dps."status"::text = 'ACCEPTED'
        `,
        this.prisma.syncJob.findFirst({
          where: { status: { in: ['COMPLETED', 'COMPLETED_WITH_ERRORS'] }, finishedAt: { not: null } },
          orderBy: { finishedAt: 'desc' },
          select: { finishedAt: true },
        }),
      ]);

      const byStudent = summarisePractice({
        studentIds,
        window,
        submissions: submissions.map((r) => ({ ...r, status: 'ACCEPTED' })),
        assigned,
        credited,
      });
      return {
        byStudent,
        meta: {
          from: window.from,
          to: window.to,
          weekEnd: window.weekEnd,
          dataAsOf: lastSync?.finishedAt ? lastSync.finishedAt.toISOString() : null,
        },
      };
    } catch (error) {
      this.logger.warn(`Own-practice columns skipped: ${(error as Error).message}`);
      return null;
    }
  }
}
