/**
 * Pace review — "is this student working problems out, or submitting answers they already have?"
 *
 * A mentor-facing flag, **informational only**: it never feeds a score, a band, a rate, a streak
 * or a leaderboard, and students never see it. It exists to point a mentor at a conversation, not
 * to pass a verdict.
 *
 * What it can and cannot know
 *
 *  * It sees *when* each submission was made, the result, and the problem. It does not see the
 *    code, the runtime, or when the student opened the problem.
 *  * So a short gap is only an **upper bound** on thinking time: a student may have solved the
 *    problem earlier in an IDE and pasted it in. That is why the flag says "unusually fast, please
 *    review", never "copied", and why one fast pair is never enough (see below).
 *
 * Why the rule is a combination
 *
 *  Backtested on 294 students before it was built: the median gap between two accepted Mediums on
 *  assigned problems was 70 seconds and 47% were under a minute, so "two accepts a minute apart"
 *  alone flags more than half the programme. A usable signal needs more than one thing to be true:
 *
 *   1. **Fast first-try accepts** — a problem accepted on its first-ever submission, sooner after the
 *      student's previous submission than the problem could be read and solved (60s Easy, 120s
 *      Medium, 240s Hard). The *share* of a student's first-try accepts that were fast is what
 *      matters, over a minimum sample, not a single event.
 *   2. **A burst** — three or more Medium/Hard problems accepted inside ten minutes.
 *   3. **Shared answers** — the same problem accepted by three or more classmates of one campus
 *      inside five minutes, more than once. Only the tool can see this; no student sees the others.
 *
 *  REVIEW needs (1) and (2). HIGH is REVIEW plus (3).
 *
 * Counted: the first accepted submission of a problem the student had never solved. Re-submitting
 * something already solved is neither fast nor slow, it is just a re-submission, and is ignored.
 *
 * Pure and dependency-free, like everything in this package: the rule is testable without a
 * database and reads identically on the server and in the browser.
 */

export type PaceDifficulty = 'EASY' | 'MEDIUM' | 'HARD';
export type PaceTier = 'REVIEW' | 'HIGH';

/** Every number the rule uses, in one place so a threshold change is one edit and one test. */
export const PACE_RULES = {
  /** Days of activity the flag is computed over, ending on the day it is computed for. */
  windowDays: 14,
  /** Accepted sooner than this after the previous submission counts as "fast", by difficulty. */
  fastGapSeconds: { EASY: 60, MEDIUM: 120, HARD: 240 } as Record<PaceDifficulty, number>,
  /** Fewer first-try accepts than this is too small a sample to say anything about a share. */
  minFirstTryAccepts: 6,
  /** Share of first-try accepts that were fast, to count as a pattern. */
  reviewFastShare: 0.7,
  burstCount: 3,
  burstWindowSeconds: 600,
  /** Same problem, same campus: this many students inside the window is a cluster. */
  clusterSize: 3,
  clusterWindowSeconds: 300,
  /** Clusters a student must appear in, on top of the REVIEW conditions, to reach HIGH. */
  highMinClusters: 2,
  maxExamples: 3,
} as const;

/** One submission, as the rule needs it. `at` is epoch seconds. */
export interface PaceSubmission {
  titleSlug: string;
  at: number;
  accepted: boolean;
  /** `null` when the problem's difficulty is not known yet: it is then left out, never guessed. */
  difficulty: PaceDifficulty | null;
  /** Whether the problem is in the Coding Hours set given to the student's campus. */
  assigned: boolean;
}

export interface PaceExample {
  titleSlug: string;
  difficulty: PaceDifficulty;
  /** Seconds between the previous submission (another problem) and this accept. */
  gapSeconds: number;
  at: number;
  assigned: boolean;
}

export interface PaceMetrics {
  /** First-ever accepts inside the window, whatever their difficulty. */
  firstEverAccepts: number;
  /** Of those, how many had a known difficulty and no earlier submission of any kind. */
  firstTryAccepts: number;
  fastFirstTry: number;
  /** `null` when there are no first-try accepts, so "0%" never stands in for "no data". */
  fastShare: number | null;
  /** Most Medium/Hard first-ever accepts inside any `burstWindowSeconds`. */
  burstSize: number;
  /** First-ever accepts whose difficulty was unknown, left out of the share. */
  unknownDifficulty: number;
  /** The fastest accepts, for the evidence a mentor sees. */
  examples: PaceExample[];
  /** First-ever accepts in the window, for the shared-answer comparison across students. */
  accepts: { titleSlug: string; at: number }[];
}

/**
 * Measure one student.
 *
 * `submissions` should include a little activity from *before* the window (a day is plenty): the
 * first accept of the window needs to know what the student submitted just before it. Only accepts
 * at or after `windowStartAt` are counted.
 *
 * `priorSeen` / `priorAccepted` are the problems the student had submitted / solved before the
 * earliest row in `submissions`, so "first-ever" and "first try" are about the student's whole
 * history, not the slice handed in.
 */
export function measurePace(input: {
  submissions: readonly PaceSubmission[];
  windowStartAt: number;
  priorSeen?: ReadonlySet<string>;
  priorAccepted?: ReadonlySet<string>;
}): PaceMetrics {
  const rules = PACE_RULES;
  const rows = [...input.submissions].sort((a, b) => a.at - b.at);
  const seenAny = new Set(input.priorSeen ?? []);
  const seenAccepted = new Set(input.priorAccepted ?? []);

  let firstEverAccepts = 0;
  let firstTryAccepts = 0;
  let fastFirstTry = 0;
  let unknownDifficulty = 0;
  const examples: PaceExample[] = [];
  const accepts: { titleSlug: string; at: number }[] = [];
  const burstPool: number[] = [];

  rows.forEach((row, index) => {
    if (row.accepted && !seenAccepted.has(row.titleSlug) && row.at >= input.windowStartAt) {
      firstEverAccepts += 1;
      accepts.push({ titleSlug: row.titleSlug, at: row.at });

      if (row.difficulty === null) {
        unknownDifficulty += 1;
      } else {
        if (row.difficulty !== 'EASY') burstPool.push(row.at);

        if (!seenAny.has(row.titleSlug)) {
          firstTryAccepts += 1;
          // A first try means no earlier row is this problem, so the row just before it is
          // necessarily another problem: the last thing the student did before starting this one.
          const previous = rows[index - 1];
          if (previous) {
            const gap = row.at - previous.at;
            if (gap < rules.fastGapSeconds[row.difficulty]) {
              fastFirstTry += 1;
              examples.push({
                titleSlug: row.titleSlug,
                difficulty: row.difficulty,
                gapSeconds: gap,
                at: row.at,
                assigned: row.assigned,
              });
            }
          }
        }
      }
    }
    if (row.accepted) seenAccepted.add(row.titleSlug);
    seenAny.add(row.titleSlug);
  });

  let burstSize = 0;
  for (let hi = 0, lo = 0; hi < burstPool.length; hi += 1) {
    while (burstPool[hi]! - burstPool[lo]! > rules.burstWindowSeconds) lo += 1;
    burstSize = Math.max(burstSize, hi - lo + 1);
  }

  examples.sort((a, b) => a.gapSeconds - b.gapSeconds || a.at - b.at);

  return {
    firstEverAccepts,
    firstTryAccepts,
    fastFirstTry,
    fastShare: firstTryAccepts > 0 ? fastFirstTry / firstTryAccepts : null,
    burstSize,
    unknownDifficulty,
    examples: examples.slice(0, rules.maxExamples),
    accepts,
  };
}

/**
 * How many same-problem clusters each student appears in.
 *
 * A cluster is `clusterSize`+ different students of ONE campus (`group`) whose first accept of the
 * same problem falls inside `clusterWindowSeconds`. Clusters are taken left to right and do not
 * overlap, so a long run of students is one cluster, not several.
 */
export function countSharedClusters(
  accepts: readonly { studentId: string; group: string; titleSlug: string; at: number }[],
): Map<string, number> {
  const byProblem = new Map<string, { studentId: string; at: number }[]>();
  for (const a of accepts) {
    const key = `${a.group}\u0000${a.titleSlug}`;
    const list = byProblem.get(key) ?? [];
    list.push({ studentId: a.studentId, at: a.at });
    byProblem.set(key, list);
  }

  const counts = new Map<string, number>();
  for (const list of byProblem.values()) {
    list.sort((a, b) => a.at - b.at);
    let i = 0;
    while (i < list.length) {
      let j = i;
      while (j + 1 < list.length && list[j + 1]!.at - list[i]!.at <= PACE_RULES.clusterWindowSeconds) j += 1;
      const members = new Set(list.slice(i, j + 1).map((m) => m.studentId));
      if (members.size >= PACE_RULES.clusterSize) {
        for (const id of members) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      i = j + 1;
    }
  }
  return counts;
}

export interface PaceVerdict {
  tier: PaceTier | null;
  /** Plain-language reasons, worded as observations rather than accusations. */
  reasons: string[];
}

/** Turn the measurements into a tier, with the reasons a mentor will read. */
export function classifyPace(metrics: PaceMetrics, clusters: number): PaceVerdict {
  const rules = PACE_RULES;
  const share = metrics.fastShare;
  const fastPattern =
    metrics.firstTryAccepts >= rules.minFirstTryAccepts && share !== null && share >= rules.reviewFastShare;
  const burst = metrics.burstSize >= rules.burstCount;
  if (!(fastPattern && burst)) return { tier: null, reasons: [] };

  const reasons = [
    `${metrics.fastFirstTry} of ${metrics.firstTryAccepts} first-try accepts (${Math.round((share ?? 0) * 100)}%) came ` +
      `sooner after the previous submission than the problem could be read and solved ` +
      `(under ${rules.fastGapSeconds.EASY}s Easy, ${rules.fastGapSeconds.MEDIUM}s Medium, ${rules.fastGapSeconds.HARD}s Hard).`,
    `${metrics.burstSize} Medium/Hard problems were accepted within ${rules.burstWindowSeconds / 60} minutes.`,
  ];
  if (clusters >= 1) {
    reasons.push(
      `Accepted the same problem within ${rules.clusterWindowSeconds / 60} minutes of ${rules.clusterSize - 1}+ ` +
        `classmates, ${clusters} time${clusters === 1 ? '' : 's'}.`,
    );
  }
  return { tier: clusters >= rules.highMinClusters ? 'HIGH' : 'REVIEW', reasons };
}

/** The one-line definition shown beside the column, from the same constants the rule uses. */
export const PACE_DEFINITION =
  'Unusually fast accepts, for a mentor to review. It is a prompt for a conversation, not proof: ' +
  'a student may have solved the problem earlier and pasted it in. It never changes a score, band or streak, ' +
  'and students do not see it.';

export const PACE_TIER_LABEL: Record<PaceTier, string> = { REVIEW: 'Review', HIGH: 'High' };

// ---------------------------------------------------------------------------------------------
// Review: what a mentor decides about a flag
// ---------------------------------------------------------------------------------------------

export type PaceReviewStatus = 'OPEN' | 'REVIEWED' | 'FALSE_POSITIVE' | 'CONFIRMED';

/** The decisions a mentor can record, in the order the buttons appear. `OPEN` reopens a flag. */
export const PACE_REVIEW_DECISIONS: readonly PaceReviewStatus[] = ['REVIEWED', 'FALSE_POSITIVE', 'CONFIRMED'];

export const PACE_STATUS_LABEL: Record<PaceReviewStatus, string> = {
  OPEN: 'Not reviewed',
  REVIEWED: 'Reviewed',
  FALSE_POSITIVE: 'False positive',
  CONFIRMED: 'Confirmed',
};

/** What each decision means, for the button tooltips: the words a mentor sees must not drift. */
export const PACE_STATUS_HELP: Record<PaceReviewStatus, string> = {
  OPEN: 'Not looked at yet.',
  REVIEWED: 'Looked at it; nothing conclusive either way.',
  FALSE_POSITIVE: 'Looked at it and this is normal for this student. The flag is hidden.',
  CONFIRMED: 'Spoke to the student and the concern is real.',
};

export const PACE_REVIEW_NOTE_MAX = 500;

/**
 * Whether a flag computed for a new day takes over the decision a mentor already made on the same
 * student's earlier flag.
 *
 * Flags are computed every day over a 14-day window, so a student who keeps the same pattern is
 * flagged again tomorrow. Without this a mentor who marked someone a false positive would have to do
 * it again every single day, and the decision would mean nothing.
 *
 * The one exception is **escalation**: a student reviewed at Review who has since become High has
 * done something the mentor did not look at (classmates' answers), so that flag starts open.
 */
export function shouldInheritReview(
  previous: { tier: PaceTier; status: PaceReviewStatus },
  nextTier: PaceTier,
): boolean {
  if (previous.status === 'OPEN') return false;
  return !(previous.tier === 'REVIEW' && nextTier === 'HIGH');
}

/** How far back a decision is carried: the window the flag itself is computed over. */
export const PACE_REVIEW_CARRY_DAYS = PACE_RULES.windowDays - 1;
