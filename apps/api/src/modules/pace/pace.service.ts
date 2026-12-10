/**
 * Pace review: computes and stores the mentor-facing "unusually fast accepts" flags.
 *
 * The rule itself is pure and lives in `@dsa/shared` (`pace.ts`), where it is unit-tested; this
 * service only gathers the inputs from the database, applies it, and stores the result.
 *
 * **Informational only.** Nothing here feeds a score, band, rate, streak or leaderboard, and a
 * failure here must never take another screen down: every caller isolates it.
 *
 * Inputs, and why each is read the way it is:
 *
 *  * **Submissions** come from the mirror, which keeps everything the sync has ever seen, not just
 *    LeetCode's latest 20. A day of activity before the window is read too, as context for the
 *    first accept of the window.
 *  * **"First-ever"** is decided against the student's whole mirrored history, so a problem solved
 *    in September and re-submitted today is not treated as a fresh, suspiciously fast solve.
 *  * **Difficulty** comes from `Problem` for assigned problems, and from a small cache
 *    (`ProblemDifficulty`) for the rest, filled from LeetCode a bounded number of problems per run.
 *    A problem whose difficulty is not known yet is left out and counted, never guessed.
 *  * **Problems are matched by `titleSlug`**, not `Submission.problemId`, which is empty for a
 *    submission that was mirrored before its problem was ever assigned.
 *
 * Recomputing never touches the review columns: a mentor's decision is theirs, not the job's.
 */

import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  PACE_RULES,
  PACE_REVIEW_CARRY_DAYS,
  PACE_REVIEW_DECISIONS,
  PACE_REVIEW_NOTE_MAX,
  shouldInheritReview,
  classifyPace,
  countSharedClusters,
  measurePace,
  type DayKey,
  type PaceDifficulty,
  type PaceReviewStatus,
  type PaceSubmission,
  type PaceTier,
} from '@dsa/shared';

import { ProgramTimeService } from '../../common/services/program-time.service';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { SUBMISSION_PROVIDER, type SubmissionProvider } from '../providers/provider.types';
import { ProviderProblemNotFoundError } from '../providers/provider.errors';

/** Difficulties looked up from LeetCode per run, so a first run on a big mirror stays bounded. */
const DEFAULT_MAX_LOOKUPS = 150;

export interface PaceRecomputeSummary {
  asOf: DayKey;
  windowFrom: DayKey;
  studentsChecked: number;
  flagged: { REVIEW: number; HIGH: number };
  /** Open flags removed because the student no longer meets the rule on this day. */
  cleared: number;
  difficultiesLooked: number;
  /** Accepted problems whose difficulty is still unknown after this run (left out, not guessed). */
  stillUnknown: number;
}

export interface PaceFlagView {
  id: string;
  tier: PaceTier;
  dayKey: DayKey;
  status: PaceReviewStatus;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  fastFirstTry: number;
  firstTryAccepts: number;
  /** 0–100, rounded, for display. */
  fastSharePct: number;
  burstSize: number;
  clusterCount: number;
  reasons: string[];
  examples: {
    titleSlug: string;
    difficulty: PaceDifficulty;
    gapSeconds: number;
    at: string;
    assigned: boolean;
  }[];
}

const TIER_RANK: Record<PaceTier, number> = { REVIEW: 1, HIGH: 2 };

@Injectable()
export class PaceService {
  private readonly logger = new Logger(PaceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly time: ProgramTimeService,
    @Inject(SUBMISSION_PROVIDER) private readonly provider: SubmissionProvider,
  ) {}

  /**
   * Compute and store the flags for one program day (default: today).
   *
   * Idempotent: running it twice gives the same rows, and a re-run refreshes the measurements
   * without disturbing any review a mentor has recorded.
   */
  async recompute(
    asOf: DayKey = this.time.today(),
    options: { maxLookups?: number } = {},
  ): Promise<PaceRecomputeSummary> {
    const windowFrom = this.time.addDays(asOf, -(PACE_RULES.windowDays - 1));
    const contextFrom = this.time.addDays(windowFrom, -1);
    const windowStart = this.time.bounds(windowFrom).start;
    const contextStart = this.time.bounds(contextFrom).start;
    const end = this.time.bounds(asOf).end;

    const students = await this.prisma.student.findMany({
      where: { status: 'ACTIVE', leetcodeUsername: { not: null } },
      select: { id: true, campusId: true },
    });
    const ids = students.map((s) => s.id);
    if (ids.length === 0) {
      return {
        asOf, windowFrom, studentsChecked: 0, flagged: { REVIEW: 0, HIGH: 0 }, cleared: 0,
        difficultiesLooked: 0, stillUnknown: 0,
      };
    }

    const rows = await this.prisma.submission.findMany({
      where: { studentId: { in: ids }, submittedAt: { gte: contextStart, lt: end } },
      select: { studentId: true, titleSlug: true, status: true, submittedAt: true },
      orderBy: { submittedAt: 'asc' },
    });

    // The student's history before the slice above: which problems they had already tried / solved.
    const earlier = await this.prisma.submission.findMany({
      where: { studentId: { in: ids }, submittedAt: { lt: contextStart } },
      select: { studentId: true, titleSlug: true, status: true },
      distinct: ['studentId', 'titleSlug', 'status'],
    });
    const priorSeen = new Map<string, Set<string>>();
    const priorAccepted = new Map<string, Set<string>>();
    for (const e of earlier) {
      (priorSeen.get(e.studentId) ?? priorSeen.set(e.studentId, new Set()).get(e.studentId)!).add(e.titleSlug);
      if (e.status === 'ACCEPTED') {
        (priorAccepted.get(e.studentId) ?? priorAccepted.set(e.studentId, new Set()).get(e.studentId)!).add(e.titleSlug);
      }
    }

    const slugs = [...new Set(rows.filter((r) => r.status === 'ACCEPTED').map((r) => r.titleSlug))];
    const { difficulty, looked } = await this.difficultiesFor(slugs, options.maxLookups ?? DEFAULT_MAX_LOOKUPS);
    const assignedByCampus = await this.assignedSlugsByCampus();

    const campusOf = new Map(students.map((s) => [s.id, s.campusId]));
    const bySlice = new Map<string, PaceSubmission[]>();
    for (const r of rows) {
      const campusId = campusOf.get(r.studentId) ?? null;
      const assigned = Boolean(
        assignedByCampus.get(campusId)?.has(r.titleSlug) || assignedByCampus.get(null)?.has(r.titleSlug),
      );
      const list = bySlice.get(r.studentId) ?? [];
      list.push({
        titleSlug: r.titleSlug,
        at: Math.floor(r.submittedAt.getTime() / 1000),
        accepted: r.status === 'ACCEPTED',
        difficulty: difficulty.get(r.titleSlug) ?? null,
        assigned,
      });
      bySlice.set(r.studentId, list);
    }

    const windowStartAt = Math.floor(windowStart.getTime() / 1000);
    const measured = new Map<string, ReturnType<typeof measurePace>>();
    const clusterInput: { studentId: string; group: string; titleSlug: string; at: number }[] = [];
    let stillUnknown = 0;
    for (const s of students) {
      const subs = bySlice.get(s.id);
      if (!subs || subs.length === 0) continue;
      const m = measurePace({
        submissions: subs,
        windowStartAt,
        priorSeen: priorSeen.get(s.id),
        priorAccepted: priorAccepted.get(s.id),
      });
      measured.set(s.id, m);
      stillUnknown += m.unknownDifficulty;
      for (const a of m.accepts) {
        clusterInput.push({ studentId: s.id, group: s.campusId ?? 'none', titleSlug: a.titleSlug, at: a.at });
      }
    }
    const clusters = countSharedClusters(clusterInput);

    const flagged = { REVIEW: 0, HIGH: 0 };
    const flaggedIds: string[] = [];
    for (const [studentId, m] of measured) {
      const clusterCount = clusters.get(studentId) ?? 0;
      const verdict = classifyPace(m, clusterCount);
      if (!verdict.tier) continue;
      flagged[verdict.tier] += 1;
      flaggedIds.push(studentId);

      const evidence = {
        reasons: verdict.reasons,
        window: { from: windowFrom, to: asOf },
        unknownDifficulty: m.unknownDifficulty,
        examples: m.examples.map((e) => ({ ...e, at: new Date(e.at * 1000).toISOString() })),
      };
      const data = {
        tier: verdict.tier,
        firstTryAccepts: m.firstTryAccepts,
        fastFirstTry: m.fastFirstTry,
        fastShare: m.fastShare ?? 0,
        burstSize: m.burstSize,
        clusterCount,
        evidence,
      };
      const existing = await this.prisma.paceFlag.findUnique({
        where: { studentId_dayKey: { studentId, dayKey: asOf } },
        select: { id: true },
      });
      if (existing) {
        // Measurements only. `status`, `reviewedBy*` and `reviewNote` are the mentor's.
        await this.prisma.paceFlag.update({ where: { id: existing.id }, data });
      } else {
        // A new day for a student a mentor has already looked at: carry the decision forward, so
        // "false positive" does not have to be said again every morning.
        const earlier = await this.latestDecision(studentId, asOf);
        const inherit =
          earlier && shouldInheritReview({ tier: earlier.tier, status: earlier.status }, verdict.tier) ? earlier : null;
        await this.prisma.paceFlag.create({
          data: {
            studentId,
            dayKey: asOf,
            ...data,
            ...(inherit
              ? {
                  status: inherit.status,
                  reviewedById: inherit.reviewedById,
                  reviewedByName: inherit.reviewedByName,
                  reviewedAt: inherit.reviewedAt,
                  reviewNote: inherit.reviewNote,
                }
              : {}),
          },
        });
      }
    }

    // A student who no longer meets the rule today: drop an OPEN flag for today, but never one a
    // mentor has already acted on.
    const cleared = await this.prisma.paceFlag.deleteMany({
      where: { dayKey: asOf, status: 'OPEN', studentId: { notIn: flaggedIds } },
    });

    this.logger.log(
      `Pace flags for ${asOf}: ${students.length} students, ${flagged.REVIEW} Review, ${flagged.HIGH} High, ` +
        `${cleared.count} cleared, ${looked} difficulties looked up, ${stillUnknown} accepts still unknown`,
    );
    return {
      asOf, windowFrom, studentsChecked: students.length, flagged, cleared: cleared.count,
      difficultiesLooked: looked, stillUnknown,
    };
  }

  /**
   * The flag to show for each student over a date range: the highest tier, and within a tier the
   * latest day. A flag a mentor marked a false positive is not shown.
   */
  async flagsFor(studentIds: string[], from: DayKey, to: DayKey): Promise<Map<string, PaceFlagView>> {
    const out = new Map<string, PaceFlagView>();
    if (studentIds.length === 0) return out;
    const flags = await this.prisma.paceFlag.findMany({
      where: {
        studentId: { in: studentIds },
        dayKey: { gte: from, lte: to },
        status: { not: 'FALSE_POSITIVE' },
      },
      orderBy: { dayKey: 'asc' },
    });
    for (const f of flags) {
      const prev = out.get(f.studentId);
      if (prev && TIER_RANK[prev.tier] > TIER_RANK[f.tier]) continue;
      out.set(f.studentId, this.toView(f));
    }
    return out;
  }

  /** The most recent day flags were computed for, so the page can say how fresh they are. */
  async latestComputedDay(): Promise<DayKey | null> {
    const row = await this.prisma.paceFlag.findFirst({ orderBy: { dayKey: 'desc' }, select: { dayKey: true } });
    return row?.dayKey ?? null;
  }

  /** Every flag a student has had, newest first, whatever its status: the panel on their page. */
  async historyFor(studentId: string, limit = 30): Promise<PaceFlagView[]> {
    const rows = await this.prisma.paceFlag.findMany({
      where: { studentId },
      orderBy: { dayKey: 'desc' },
      take: Math.min(Math.max(limit, 1), 100),
    });
    return rows.map((r) => this.toView(r));
  }

  /** The student a flag belongs to, so the caller can check the mentor may see them first. */
  async studentIdOf(flagId: string): Promise<string> {
    const row = await this.prisma.paceFlag.findUnique({ where: { id: flagId }, select: { studentId: true } });
    if (!row) throw new NotFoundException('That flag was not found.');
    return row.studentId;
  }

  /**
   * Record what a mentor decided about a flag (`OPEN` reopens it).
   *
   * The decision also applies to the student's other still-open flags from the same stretch of
   * activity (their 14-day windows overlap), so dismissing the latest day does not leave an older
   * day's flag to reappear in a wider date range. It does not reach a *later, escalated* flag: a
   * student reviewed at Review who has become High has done something the mentor never looked at.
   */
  async review(
    flagId: string,
    actor: { id: string; name: string },
    input: { status: PaceReviewStatus; note?: string | null },
  ): Promise<{ flag: PaceFlagView; alsoApplied: number }> {
    if (input.status !== 'OPEN' && !PACE_REVIEW_DECISIONS.includes(input.status)) {
      throw new BadRequestException('Not a valid decision.');
    }
    const note = input.note?.trim() ? input.note.trim() : null;
    if (note && note.length > PACE_REVIEW_NOTE_MAX) {
      throw new BadRequestException(`The note can be at most ${PACE_REVIEW_NOTE_MAX} characters.`);
    }
    const flag = await this.prisma.paceFlag.findUnique({ where: { id: flagId } });
    if (!flag) throw new NotFoundException('That flag was not found.');

    const decided =
      input.status === 'OPEN'
        ? { status: 'OPEN' as const, reviewedById: null, reviewedByName: null, reviewedAt: null, reviewNote: null }
        : { status: input.status, reviewedById: actor.id, reviewedByName: actor.name, reviewedAt: new Date(), reviewNote: note };

    const lo = this.time.addDays(flag.dayKey, -PACE_REVIEW_CARRY_DAYS);
    const hi = this.time.addDays(flag.dayKey, PACE_REVIEW_CARRY_DAYS);
    const [updated, alsoApplied] = await this.prisma.$transaction(async (tx) => {
      const target = await tx.paceFlag.update({ where: { id: flag.id }, data: decided });
      let applied = 0;
      if (input.status !== 'OPEN') {
        const others = await tx.paceFlag.findMany({
          where: { studentId: flag.studentId, id: { not: flag.id }, status: 'OPEN', dayKey: { gte: lo, lte: hi } },
          select: { id: true, dayKey: true, tier: true },
        });
        const ids = others
          .filter(
            (o) =>
              o.dayKey < flag.dayKey || shouldInheritReview({ tier: flag.tier, status: input.status }, o.tier),
          )
          .map((o) => o.id);
        if (ids.length > 0) applied = (await tx.paceFlag.updateMany({ where: { id: { in: ids } }, data: decided })).count;
      }
      return [target, applied] as const;
    });
    return { flag: this.toView(updated), alsoApplied };
  }

  // ---------------------------------------------------------------------------------------------

  /** Difficulty for each slug: `Problem` first, then the cache, then LeetCode (bounded). Also used by the submission timeline. */
  async difficultiesFor(
    slugs: string[],
    maxLookups: number,
  ): Promise<{ difficulty: Map<string, PaceDifficulty>; looked: number }> {
    const difficulty = new Map<string, PaceDifficulty>();
    if (slugs.length === 0) return { difficulty, looked: 0 };

    const known = await this.prisma.problem.findMany({
      where: { titleSlug: { in: slugs } },
      select: { titleSlug: true, difficulty: true },
    });
    for (const p of known) difficulty.set(p.titleSlug, p.difficulty);

    const missing = slugs.filter((s) => !difficulty.has(s));
    if (missing.length > 0) {
      const cached = await this.prisma.problemDifficulty.findMany({
        where: { titleSlug: { in: missing } },
        select: { titleSlug: true, difficulty: true },
      });
      for (const c of cached) difficulty.set(c.titleSlug, c.difficulty);
    }

    let looked = 0;
    for (const slug of slugs.filter((s) => !difficulty.has(s)).slice(0, maxLookups)) {
      try {
        const meta = await this.provider.fetchProblemMetadata(slug);
        difficulty.set(slug, meta.difficulty);
        await this.prisma.problemDifficulty.upsert({
          where: { titleSlug: slug },
          create: { titleSlug: slug, difficulty: meta.difficulty },
          update: { difficulty: meta.difficulty },
        });
        looked += 1;
      } catch (error) {
        if (error instanceof ProviderProblemNotFoundError) continue; // not on LeetCode: nothing to learn
        // A provider outage or rate limit: stop here rather than hammer it. The next run resumes.
        this.logger.warn(`Difficulty lookup stopped at ${slug}: ${(error as Error).message}`);
        break;
      }
    }
    return { difficulty, looked };
  }

  /** Every problem ever assigned, by campus (`null` = assigned to everyone). Also used by the submission timeline. */
  async assignedSlugsByCampus(): Promise<Map<string | null, Set<string>>> {
    const rows = await this.prisma.assignmentProblem.findMany({
      select: { problem: { select: { titleSlug: true } }, assignment: { select: { campusId: true } } },
    });
    const out = new Map<string | null, Set<string>>();
    for (const r of rows) {
      const key = r.assignment.campusId ?? null;
      const set = out.get(key) ?? new Set<string>();
      set.add(r.problem.titleSlug);
      out.set(key, set);
    }
    return out;
  }

  /** The student's most recent flag in the carry-over window that a mentor has already decided on. */
  private latestDecision(studentId: string, asOf: DayKey) {
    return this.prisma.paceFlag.findFirst({
      where: {
        studentId,
        status: { not: 'OPEN' },
        dayKey: { gte: this.time.addDays(asOf, -PACE_REVIEW_CARRY_DAYS), lte: this.time.addDays(asOf, -1) },
      },
      orderBy: { dayKey: 'desc' },
    });
  }

  private toView(f: {
    id: string; tier: PaceTier; dayKey: string; status: PaceReviewStatus; reviewedByName: string | null;
    reviewedAt: Date | null; reviewNote: string | null; fastFirstTry: number; firstTryAccepts: number;
    fastShare: number; burstSize: number; clusterCount: number; evidence: unknown;
  }): PaceFlagView {
    const evidence = f.evidence as { reasons?: string[]; examples?: PaceFlagView['examples'] };
    return {
      id: f.id,
      tier: f.tier,
      dayKey: f.dayKey,
      status: f.status,
      reviewedByName: f.reviewedByName,
      reviewedAt: f.reviewedAt ? f.reviewedAt.toISOString() : null,
      reviewNote: f.reviewNote,
      fastFirstTry: f.fastFirstTry,
      firstTryAccepts: f.firstTryAccepts,
      fastSharePct: Math.round(f.fastShare * 100),
      burstSize: f.burstSize,
      clusterCount: f.clusterCount,
      reasons: evidence.reasons ?? [],
      examples: evidence.examples ?? [],
    };
  }
}
