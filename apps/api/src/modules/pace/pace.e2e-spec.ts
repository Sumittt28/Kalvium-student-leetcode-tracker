/**
 * Pace review against a real database: the rule applied to stored submissions, what is kept
 * across recomputes, and what Campus Analysis shows (and to whom).
 *
 * The rule's arithmetic is unit-tested in `@dsa/shared`; what is checked here is the part that can
 * only go wrong with a database: that "first-ever" is decided against the student's whole history,
 * that problems are matched by slug, that non-assigned problems get a difficulty, that a mentor's
 * review survives a recompute, and that the flag reaches mentors and admins and nobody else.
 *
 * Fixtures live under a unique prefix, in a far-future window, and are removed in `afterAll`.
 */

import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PaceService } from './pace.service';
import { CampusAnalysisService } from '../analytics/campus-analysis.service';
import { MentorScopeService } from '../campuses/mentor-scope.service';
import { CampusesService } from '../campuses/campuses.service';
import { ProgramTimeService } from '../../common/services/program-time.service';
import { ProviderProblemNotFoundError } from '../providers/provider.errors';
import type { RequestUser } from '../../common/decorators';

const prisma = new PrismaClient();
const RUN = `e2e-pace-${Date.now()}`;
const STAMP = Date.now().toString(36).toUpperCase();
const IST = '+05:30';
const ASOF = '2099-08-05';
const DAY = ASOF;
const OLD_DAY = '2099-06-01'; // far before the 14-day window

const time = new ProgramTimeService({ program: { timezone: 'Asia/Kolkata' } } as never);

/** The LeetCode lookup, faked: which slugs have a difficulty, which do not exist, and how often it was asked. */
const lookups: string[] = [];
const provider = {
  fetchProblemMetadata: async (slug: string) => {
    lookups.push(slug);
    if (slug.includes('-ghost-')) throw new ProviderProblemNotFoundError(slug);
    return { difficulty: 'MEDIUM' };
  },
} as never;
const pace = new PaceService(prisma as never, time, provider);

const scope = new MentorScopeService(prisma as never);
const cache = { remember: (_k: string, _t: number, fn: () => unknown) => fn() } as never;
const campuses = new CampusesService(prisma as never, time, cache, scope);
const analysis = new CampusAnalysisService(prisma as never, time, scope, campuses, pace);
const asRole = (role: string, id = ''): RequestUser => ({ id, email: 'x@x.invalid', name: 'X', role, studentId: null }) as RequestUser;

let campusId: string;
let otherCampusId: string;
let batchId: string;
let mentorId: string;
const ids: Record<string, string> = {};
const assignmentIds: string[] = [];
const problemIds: string[] = [];
let seq = 0;

const slug = (name: string) => `${RUN}-${name}`.toLowerCase();

async function makeStudent(key: string, campus = campusId): Promise<void> {
  const row = await prisma.student.create({
    data: {
      name: `${RUN} ${key}`, email: `${RUN}-${key}@pace.invalid`, leetcodeUsername: `${RUN}-${key}`,
      campusId: campus, batchId, status: 'ACTIVE', createdAt: new Date(`2099-05-01T09:00:00${IST}`),
      syncState: { create: { status: 'OK', lastSyncedAt: new Date(`${DAY}T08:00:00${IST}`) } },
    },
  });
  ids[key] = row.id;
}

/** One submission at `HH:MM:SS` on `day` (program time). */
async function submit(key: string, titleSlug: string, hms: string, ok = true, day = DAY): Promise<void> {
  await prisma.submission.create({
    data: {
      studentId: ids[key]!, providerSubmissionId: `${RUN}-${++seq}`, titleSlug, title: titleSlug,
      status: ok ? 'ACCEPTED' : 'ATTEMPTED_NOT_ACCEPTED', submittedAt: new Date(`${day}T${hms}${IST}`), dayKey: day,
    },
  });
}
const clock = (offsetSeconds: number): string => {
  const total = 15 * 3600 + offsetSeconds;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(Math.floor(total / 3600))}:${p(Math.floor((total % 3600) / 60))}:${p(total % 60)}`;
};

/** n accepted Mediums, `gap` seconds apart, starting `start` seconds after 15:00. */
async function run(key: string, prefix: string, n: number, gap: number, start = 0): Promise<string[]> {
  const slugs: string[] = [];
  for (let i = 0; i < n; i += 1) {
    const s = slug(`${prefix}-${i}`);
    slugs.push(s);
    await submit(key, s, clock(start + i * gap));
  }
  return slugs;
}

async function assign(slugs: string[], dayKey: string, campus = campusId): Promise<void> {
  const problems = [];
  for (const s of slugs) {
    const p = await prisma.problem.create({ data: { titleSlug: s, title: s, difficulty: 'MEDIUM', url: `https://leetcode.com/problems/${s}/` } });
    problemIds.push(p.id);
    problems.push(p);
  }
  const a = await prisma.assignment.create({
    data: {
      dayKey, campusId: campus, batchId, originalCampusId: campus, originalBatchId: batchId, title: `${RUN} ${dayKey}`,
      problems: { create: problems.map((p, i) => ({ problemId: p.id, position: i + 1 })) },
    },
  });
  assignmentIds.push(a.id);
}

const flagFor = (key: string) => prisma.paceFlag.findUnique({ where: { studentId_dayKey: { studentId: ids[key]!, dayKey: ASOF } } });

beforeAll(async () => {
  campusId = (await prisma.campus.create({ data: { code: `PC${STAMP}`.slice(0, 10), name: `${RUN} campus`, codingHoursEnabled: true } })).id;
  otherCampusId = (await prisma.campus.create({ data: { code: `PD${STAMP}`.slice(0, 10), name: `${RUN} other`, codingHoursEnabled: true } })).id;
  batchId = (await prisma.batch.create({ data: { name: `${RUN} A`, code: 'A', campusId } })).id;
  mentorId = (await prisma.user.create({ data: { email: `${RUN}-mentor@pace.invalid`, passwordHash: 'x', name: 'Mentor', role: 'MENTOR' } })).id;
  await prisma.mentorCampus.create({ data: { userId: mentorId, campusId } });

  for (const k of ['fast', 'slow', 'hi1', 'hi2', 'hi3', 'resub', 'few', 'unknown', 'own', 'gap', 'retry', 'oldburst', 'duoA', 'duoB']) await makeStudent(k);
  await makeStudent('elsewhere', otherCampusId);
  await makeStudent('duoC', otherCampusId);

  // fast: 8 assigned Mediums, 20s apart. 7 of 8 are fast first tries, in one burst. -> REVIEW
  await assign(await run('fast', 'fast', 8, 20), '2099-08-04');
  // slow: 8 Mediums, 15 minutes apart. Same problems solved, nothing unusual. -> not flagged
  await run('slow', 'slow', 8, 900);
  // hi1-3: the same 8 problems, a few seconds apart from each other, 20s between problems. -> HIGH
  const shared: string[] = [];
  for (let i = 0; i < 8; i += 1) shared.push(slug(`shared-${i}`));
  await assign(shared, '2099-08-03');
  for (const [k, off] of [['hi1', 0], ['hi2', 30], ['hi3', 60]] as const) for (let i = 0; i < 8; i += 1) await submit(k, shared[i]!, clock(2000 + off + i * 20));
  // resub: solved 8 problems long ago, re-submits them quickly today. Not first-ever. -> not flagged
  for (let i = 0; i < 8; i += 1) await submit('resub', slug(`old-${i}`), clock(i * 1000), true, OLD_DAY);
  for (let i = 0; i < 8; i += 1) await submit('resub', slug(`old-${i}`), clock(4000 + i * 20));
  // few: only 4 fast accepts. Too small a sample. -> not flagged
  await run('few', 'few', 4, 20);
  // unknown: 8 fast accepts of problems LeetCode has never heard of. Difficulty unknown. -> not flagged
  await run('unknown', 'ghost-x', 8, 20);
  // own: 8 fast accepts of problems nobody assigned. Difficulty comes from LeetCode. -> REVIEW
  await run('own', 'own', 8, 20);
  // gap: 8 fast accepts, but only 3 minutes apart in two sittings. Gaps too long. -> not flagged
  await run('gap', 'gap', 8, 200);
  // retry: failed 8 problems long ago, accepts them today 20s apart. Not first tries. -> not flagged
  for (let i = 0; i < 8; i += 1) await submit('retry', slug(`retry-${i}`), clock(i * 1000), false, OLD_DAY);
  for (let i = 0; i < 8; i += 1) await submit('retry', slug(`retry-${i}`), clock(i * 20));
  // oldburst: 6 NEW problems, each right after a failed attempt on another one (fast), but 700s apart, so no
  // burst of new solves. Three problems solved long ago are re-submitted inside two of those windows: if they were
  // counted as fresh solves they would make a burst. -> not flagged
  for (let i = 0; i < 3; i += 1) await submit('oldburst', slug(`ob-old-${i}`), clock(i * 1000), true, OLD_DAY);
  for (let i = 0; i < 6; i += 1) {
    await submit('oldburst', slug(`ob-miss-${i}`), clock(i * 700), false);
    await submit('oldburst', slug(`ob-new-${i}`), clock(i * 700 + 30));
  }
  for (let i = 0; i < 3; i += 1) await submit('oldburst', slug(`ob-old-${i}`), clock(3 * 700 + 60 + i * 20));
  // duoA, duoB at one campus and duoC at another, the same 8 problems minutes apart. Only two classmates per
  // campus, so there is no cluster: each is REVIEW (fast burst), never HIGH.
  const duo = [];
  for (let i = 0; i < 8; i += 1) duo.push(slug(`duo-${i}`));
  for (const [k, off] of [['duoA', 0], ['duoB', 30], ['duoC', 60]] as const) for (let i = 0; i < 8; i += 1) await submit(k, duo[i]!, clock(6000 + off + i * 20));
  // elsewhere: the same shared problems at ANOTHER campus; must not join the first campus's cluster
  await submit('elsewhere', shared[0]!, clock(2010));
});

afterAll(async () => {
  const sids = Object.values(ids);
  await prisma.paceFlag.deleteMany({ where: { studentId: { in: sids } } });
  await prisma.submission.deleteMany({ where: { studentId: { in: sids } } });
  await prisma.assignmentProblem.deleteMany({ where: { assignmentId: { in: assignmentIds } } });
  await prisma.assignment.deleteMany({ where: { id: { in: assignmentIds } } });
  await prisma.student.deleteMany({ where: { id: { in: sids } } });
  await prisma.problem.deleteMany({ where: { id: { in: problemIds } } });
  await prisma.problemDifficulty.deleteMany({ where: { titleSlug: { startsWith: RUN.toLowerCase() } } });
  await prisma.mentorCampus.deleteMany({ where: { userId: mentorId } });
  await prisma.user.deleteMany({ where: { id: mentorId } });
  await prisma.batch.deleteMany({ where: { id: batchId } });
  await prisma.campus.deleteMany({ where: { id: { in: [campusId, otherCampusId] } } });
  await prisma.$disconnect();
});

describe('pace flags: who gets flagged', () => {
  let summary: Awaited<ReturnType<PaceService['recompute']>>;
  beforeAll(async () => { summary = await pace.recompute(ASOF); });

  it('flags a fast burst of first-try accepts as REVIEW', async () => {
    const f = await flagFor('fast');
    expect(f?.tier).toBe('REVIEW');
    expect(f).toMatchObject({ firstTryAccepts: 8, fastFirstTry: 7, burstSize: 8, clusterCount: 0 });
    expect(f!.fastShare).toBeCloseTo(7 / 8);
  });

  it('flags the three students who accepted the same problems minutes apart as HIGH', async () => {
    for (const k of ['hi1', 'hi2', 'hi3']) {
      const f = await flagFor(k);
      expect(f?.tier, k).toBe('HIGH');
      expect(f!.clusterCount, k).toBeGreaterThanOrEqual(2);
    }
  });

  it('does not count another campus toward the cluster', async () => {
    expect(await flagFor('elsewhere')).toBeNull();
    for (const k of ['duoA', 'duoB', 'duoC']) {
      const f = await flagFor(k);
      expect(f?.tier, k).toBe('REVIEW'); // fast burst, but never three classmates at one campus
      expect(f!.clusterCount, k).toBe(0);
    }
  });

  it('decides "first try" against the whole history: problems failed long ago are not first tries', async () => {
    expect(await flagFor('retry')).toBeNull();
  });

  it('does not let old solves, re-submitted, make up a burst of new ones', async () => {
    expect(await flagFor('oldburst')).toBeNull();
  });

  it('does not flag a student who works at a normal pace', async () => {
    expect(await flagFor('slow')).toBeNull();
  });

  it('does not treat re-submitting problems solved long ago as fast solves', async () => {
    expect(await flagFor('resub')).toBeNull();
  });

  it('needs enough first-try accepts to call it a pattern', async () => {
    expect(await flagFor('few')).toBeNull();
  });

  it('does not flag on problems whose difficulty cannot be found (never guesses), and says how many', async () => {
    expect(await flagFor('unknown')).toBeNull();
    expect(summary.stillUnknown).toBeGreaterThanOrEqual(8);
  });

  it('is not fooled by a student who is quick but pauses between problems', async () => {
    expect(await flagFor('gap')).toBeNull();
  });

  it('covers problems that were never assigned: difficulty is fetched and cached', async () => {
    const f = await flagFor('own');
    expect(f?.tier).toBe('REVIEW');
    const cached = await prisma.problemDifficulty.findMany({ where: { titleSlug: { startsWith: slug('own-') } } });
    expect(cached).toHaveLength(8);
    expect(cached.every((c) => c.difficulty === 'MEDIUM')).toBe(true);
  });

  it('records which accepts were assigned and which were not, in the evidence a mentor reads', async () => {
    const own = (await flagFor('own'))!.evidence as { examples: { assigned: boolean }[]; reasons: string[] };
    expect(own.examples.length).toBeGreaterThan(0);
    expect(own.examples.every((e) => e.assigned === false)).toBe(true);
    const fast = (await flagFor('fast'))!.evidence as { examples: { assigned: boolean }[]; reasons: string[] };
    expect(fast.examples.every((e) => e.assigned === true)).toBe(true);
    expect(fast.reasons.join(' ')).toMatch(/7 of 8 first-try accepts \(88%\)/);
  });
});

describe('pace flags: a recompute is safe to repeat and respects mentors', () => {
  it('is idempotent: running again gives the same rows', async () => {
    const before = await prisma.paceFlag.count({ where: { studentId: { in: Object.values(ids) } } });
    await pace.recompute(ASOF);
    await pace.recompute(ASOF);
    expect(await prisma.paceFlag.count({ where: { studentId: { in: Object.values(ids) } } })).toBe(before);
  });

  it('asks LeetCode only for what the cache does not already know', async () => {
    lookups.length = 0;
    await pace.recompute(ASOF);
    expect(lookups.filter((l) => l.includes('-own-'))).toHaveLength(0); // cached on the first run
  });

  it('never overwrites a mentor\'s review when it refreshes the measurements', async () => {
    await prisma.paceFlag.update({
      where: { studentId_dayKey: { studentId: ids.fast!, dayKey: ASOF } },
      data: { status: 'REVIEWED', reviewedByName: 'Mentor M', reviewedAt: new Date(), reviewNote: 'spoke to them' },
    });
    await pace.recompute(ASOF);
    expect(await flagFor('fast')).toMatchObject({ status: 'REVIEWED', reviewedByName: 'Mentor M', reviewNote: 'spoke to them', tier: 'REVIEW' });
  });

  it('clears an OPEN flag the student no longer earns, but keeps one a mentor already acted on', async () => {
    // hi1 stops meeting the rule: remove their submissions. Their flag is OPEN, so it goes.
    // fast keeps a REVIEWED flag even though it too no longer qualifies.
    await prisma.submission.deleteMany({ where: { studentId: { in: [ids.hi1!, ids.fast!] } } });
    await pace.recompute(ASOF);
    expect(await flagFor('hi1')).toBeNull();
    expect(await flagFor('fast')).toMatchObject({ status: 'REVIEWED' });
  });

  it('a FALSE_POSITIVE is not shown', async () => {
    await prisma.paceFlag.update({ where: { studentId_dayKey: { studentId: ids.hi2!, dayKey: ASOF } }, data: { status: 'FALSE_POSITIVE' } });
    const shown = await pace.flagsFor([ids.hi2!, ids.hi3!], ASOF, ASOF);
    expect(shown.has(ids.hi2!)).toBe(false);
  });
});

describe('Campus Analysis shows pace to mentors and admins only', () => {
  const range = { campusId: '', from: '2099-08-03', to: ASOF };
  const rowOf = (res: { students: { studentId: string; pace?: unknown }[] }, key: string) => res.students.find((s) => s.studentId === ids[key])!;

  it('gives an admin the flag on the row, with the reasons', async () => {
    const res = await analysis.codingHoursOverview(asRole('ADMIN'), { ...range, campusId });
    expect(res.pace).toEqual({ asOf: ASOF });
    // 'own' is untouched by the tests above, so its flag is stable here.
    const row = rowOf(res as never, 'own') as { pace: { tier: string; reasons: string[] } };
    expect(row.pace.tier).toBe('REVIEW');
    expect(row.pace.reasons.length).toBeGreaterThan(0);
    expect((rowOf(res as never, 'slow') as { pace: unknown }).pace).toBeNull();
  });

  it('gives a mentor who has the campus the same', async () => {
    const res = await analysis.codingHoursOverview(asRole('MENTOR', mentorId), { ...range, campusId });
    expect(res.pace).toBeDefined();
  });

  it('gives a read-only viewer no pace information at all', async () => {
    const res = await analysis.codingHoursOverview(asRole('VIEWER'), { ...range, campusId });
    expect(res.pace).toBeUndefined();
    expect(JSON.stringify(res)).not.toContain('"pace"');
  });

  it('leaves every other figure alone, and never breaks the screen if pace fails', async () => {
    const broken = new CampusAnalysisService(prisma as never, time, scope, campuses, {
      flagsFor: async () => { throw new Error('boom'); }, latestComputedDay: async () => null,
    } as never);
    const ok = await analysis.codingHoursOverview(asRole('ADMIN'), { ...range, campusId });
    const res = await broken.codingHoursOverview(asRole('ADMIN'), { ...range, campusId });
    expect(res.pace).toBeUndefined();
    expect(res.students.map((s) => [s.studentId, s.weekly, s.band])).toEqual(ok.students.map((s) => [s.studentId, s.weekly, s.band]));
  });

  it('does not change any score, band or rate: figures are identical with and without flags', async () => {
    const withFlags = await analysis.codingHoursOverview(asRole('ADMIN'), { ...range, campusId });
    await prisma.paceFlag.deleteMany({ where: { studentId: { in: Object.values(ids) } } });
    const withoutFlags = await analysis.codingHoursOverview(asRole('ADMIN'), { ...range, campusId });
    const strip = (r: typeof withFlags) => r.students.map((s) => ({ ...s, pace: undefined }));
    expect(strip(withFlags)).toEqual(strip(withoutFlags));
    expect(withFlags.summary).toEqual(withoutFlags.summary);
  });
});


// ---------------------------------------------------------------------------------------------
// Review: the decision a mentor records, and how it carries from one day to the next
// ---------------------------------------------------------------------------------------------

describe('pace review: recording a decision', () => {
  const actor = { id: '11111111-1111-4111-8111-111111111111', name: 'Mentor M' };
  const D = (offset: number) => time.addDays(ASOF, offset);
  let flagId: string;
  const view = (key: string) => prisma.paceFlag.findMany({ where: { studentId: ids[key]! }, orderBy: { dayKey: 'asc' } });

  beforeAll(async () => {
    await makeStudent('rv');
    await run('rv', 'rv', 8, 20, 9000); // fast burst of 8 own problems -> REVIEW on ASOF
    await pace.recompute(ASOF);
    flagId = (await flagFor('rv'))!.id;
    // Other flags of the same student: an older one in the same stretch, a later escalated one, and one far away.
    const common = { studentId: ids.rv!, firstTryAccepts: 8, fastFirstTry: 7, fastShare: 0.875, burstSize: 8, evidence: { reasons: [], examples: [] } };
    await prisma.paceFlag.createMany({
      data: [
        { ...common, dayKey: D(-3), tier: 'REVIEW', clusterCount: 0 },
        { ...common, dayKey: D(3), tier: 'HIGH', clusterCount: 3 },
        { ...common, dayKey: D(20), tier: 'REVIEW', clusterCount: 0 },
      ],
    });
  });

  it('records who decided, when, and the note, and returns the flag', async () => {
    const r = await pace.review(flagId, actor, { status: 'FALSE_POSITIVE', note: '  works in an IDE first  ' });
    expect(r.flag).toMatchObject({ status: 'FALSE_POSITIVE', reviewedByName: 'Mentor M', reviewNote: 'works in an IDE first' });
    expect(r.flag.reviewedAt).toBeTruthy();
    expect(await flagFor('rv')).toMatchObject({ status: 'FALSE_POSITIVE', reviewedById: actor.id });
  });

  it('applies to the same student\'s other open flags from the same stretch of activity', async () => {
    const rows = await view('rv');
    expect(rows.find((r) => r.dayKey === D(-3))!.status).toBe('FALSE_POSITIVE');
  });

  it('does NOT dismiss a later flag that escalated to High: the classmates\' answers were never looked at', async () => {
    expect((await view('rv')).find((r) => r.dayKey === D(3))!.status).toBe('OPEN');
  });

  it('leaves flags from an unrelated stretch alone', async () => {
    expect((await view('rv')).find((r) => r.dayKey === D(20))!.status).toBe('OPEN');
  });

  it('reports how many other flags the decision also covered', async () => {
    await prisma.paceFlag.updateMany({ where: { studentId: ids.rv! }, data: { status: 'OPEN', reviewedById: null, reviewedByName: null, reviewedAt: null, reviewNote: null } });
    const r = await pace.review(flagId, actor, { status: 'REVIEWED' });
    expect(r.alsoApplied).toBe(1); // D(-3) only; D(3) is an escalation and D(20) is out of range
  });

  it('reopening clears the decision, the reviewer and the note, and reopens only that flag', async () => {
    await pace.review(flagId, actor, { status: 'CONFIRMED', note: 'spoke to them' });
    const olderBefore = (await view('rv')).find((x) => x.dayKey === D(-3))!.status;
    const r = await pace.review(flagId, actor, { status: 'OPEN' });
    expect(r.flag).toMatchObject({ status: 'OPEN', reviewedByName: null, reviewedAt: null, reviewNote: null });
    expect((await view('rv')).find((x) => x.dayKey === D(-3))!.status).toBe(olderBefore); // untouched by the reopen
    expect(r.alsoApplied).toBe(0);
  });

  it('never overwrites a decision already recorded on another flag when it spreads', async () => {
    // D(-3) carries REVIEWED from earlier. Deciding CONFIRMED on the main flag must not replace it.
    await prisma.paceFlag.updateMany({ where: { studentId: ids.rv!, dayKey: D(-3) }, data: { status: 'REVIEWED', reviewedByName: 'Someone Else' } });
    const r = await pace.review(flagId, actor, { status: 'CONFIRMED' });
    expect(r.alsoApplied).toBe(0);
    expect(await prisma.paceFlag.findFirst({ where: { studentId: ids.rv!, dayKey: D(-3) } })).toMatchObject({ status: 'REVIEWED', reviewedByName: 'Someone Else' });
  });

  it('refuses a decision it does not know, an over-long note, and a flag that does not exist', async () => {
    await expect(pace.review(flagId, actor, { status: 'DELETED' as never })).rejects.toThrow(/valid decision/);
    await expect(pace.review(flagId, actor, { status: 'REVIEWED', note: 'x'.repeat(501) })).rejects.toThrow(/500/);
    await expect(pace.review('00000000-0000-4000-8000-000000000000', actor, { status: 'REVIEWED' })).rejects.toThrow(/not found/);
  });

  it('treats a blank note as no note', async () => {
    const r = await pace.review(flagId, actor, { status: 'REVIEWED', note: '   ' });
    expect(r.flag.reviewNote).toBeNull();
  });

  it('shows a student their whole history, including dismissed flags, newest first', async () => {
    await pace.review(flagId, actor, { status: 'FALSE_POSITIVE' });
    const h = await pace.historyFor(ids.rv!);
    expect(h.map((x) => x.dayKey)).toEqual([...h.map((x) => x.dayKey)].sort().reverse());
    expect(h.some((x) => x.status === 'FALSE_POSITIVE')).toBe(true);
  });

  it('hides a false positive from Campus Analysis but shows a Confirmed or Reviewed one, with who and why', async () => {
    await pace.review(flagId, actor, { status: 'FALSE_POSITIVE' });
    // D(-3) was covered by the decision above; the only open flags left for this student are the later ones.
    const hidden = await pace.flagsFor([ids.rv!], ASOF, ASOF);
    expect(hidden.has(ids.rv!)).toBe(false);
    await pace.review(flagId, actor, { status: 'CONFIRMED', note: 'spoke to them' });
    const shown = (await pace.flagsFor([ids.rv!], ASOF, ASOF)).get(ids.rv!)!;
    expect(shown).toMatchObject({ status: 'CONFIRMED', reviewedByName: 'Mentor M', reviewNote: 'spoke to them' });
  });
});

describe('pace review: a decision carries to the next day\'s flag', () => {
  const NEXT = '2099-08-06';
  const actor = { id: '22222222-2222-4222-8222-222222222222', name: 'Mentor N' };
  const base = (studentId: string, dayKey: string, tier: 'REVIEW' | 'HIGH', status: 'OPEN' | 'CONFIRMED' | 'FALSE_POSITIVE') => ({
    studentId, dayKey, tier, status, firstTryAccepts: 8, fastFirstTry: 7, fastShare: 0.875, burstSize: 8,
    clusterCount: tier === 'HIGH' ? 3 : 0, evidence: { reasons: [], examples: [] },
    ...(status === 'OPEN' ? {} : { reviewedById: actor.id, reviewedByName: actor.name, reviewedAt: new Date(), reviewNote: 'looked into it' }),
  });
  const next = (key: string) => prisma.paceFlag.findUnique({ where: { studentId_dayKey: { studentId: ids[key]!, dayKey: NEXT } } });

  beforeAll(async () => {
    // three students with the REVIEW pattern; one earlier decision each, at different distances
    for (const k of ['carry', 'edge', 'stale', 'open']) { await makeStudent(k); await run(k, k, 8, 20, 11000); }
    // three students with the HIGH pattern, the same 8 problems minutes apart
    const shared = Array.from({ length: 8 }, (_, i) => slug(`esc-${i}`));
    await assign(shared, '2099-08-02');
    for (const [k, off] of [['esc1', 0], ['esc2', 30], ['esc3', 60]] as const) {
      await makeStudent(k);
      for (let i = 0; i < 8; i += 1) await submit(k, shared[i]!, clock(13000 + off + i * 20));
    }
    await prisma.paceFlag.createMany({
      data: [
        base(ids.carry!, time.addDays(NEXT, -1), 'REVIEW', 'FALSE_POSITIVE'),   // yesterday, decided
        base(ids.edge!, time.addDays(NEXT, -13), 'REVIEW', 'CONFIRMED'),         // the oldest day still carried
        base(ids.stale!, time.addDays(NEXT, -14), 'REVIEW', 'CONFIRMED'),        // one day too old
        base(ids.open!, time.addDays(NEXT, -1), 'REVIEW', 'OPEN'),               // yesterday, never looked at
        base(ids.esc1!, time.addDays(NEXT, -1), 'REVIEW', 'CONFIRMED'),          // was Review, is now High
        base(ids.esc2!, time.addDays(NEXT, -1), 'HIGH', 'FALSE_POSITIVE'),       // was High, still High
      ],
    });
    await pace.recompute(NEXT);
  });

  it('carries yesterday\'s decision, its reviewer and its note to the new day', async () => {
    expect(await next('carry')).toMatchObject({ tier: 'REVIEW', status: 'FALSE_POSITIVE', reviewedByName: 'Mentor N', reviewNote: 'looked into it' });
  });

  it('carries a decision as far back as the window the flag is computed over (13 days)', async () => {
    expect((await next('edge'))!.status).toBe('CONFIRMED');
  });

  it('does not carry a decision made before that window', async () => {
    expect((await next('stale'))!.status).toBe('OPEN');
  });

  it('carries nothing when nobody had decided anything', async () => {
    expect((await next('open'))!.status).toBe('OPEN');
  });

  it('starts an escalation from Review to High OPEN: it is something the mentor has not seen', async () => {
    const f = await next('esc1');
    expect(f).toMatchObject({ tier: 'HIGH', status: 'OPEN', reviewedByName: null });
  });

  it('does carry a decision on a flag that was already High', async () => {
    expect(await next('esc2')).toMatchObject({ tier: 'HIGH', status: 'FALSE_POSITIVE' });
  });

  it('is safe to recompute the same day again: the carried decision stays', async () => {
    await pace.recompute(NEXT);
    expect((await next('carry'))!.status).toBe('FALSE_POSITIVE');
  });
});
