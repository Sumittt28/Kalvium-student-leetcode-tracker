/**
 * "Never two syncs at once, and never a sync the data does not need", against a real database.
 *
 * Every situation here is one that happened or could: a scheduler tick landing while a sync runs, ten
 * people pressing Sync, a server restart leaving a job stuck as RUNNING, someone re-syncing one student's
 * row (which must not make the whole programme look fresh), a sync that finished with some students
 * failing (the normal state: private profiles).
 *
 * These suites assume a database of their own (see vitest.e2e.config.ts): they clear in-flight and recent
 * sync jobs first so earlier suites cannot make the data look fresh. Fixtures use a unique prefix.
 */

import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SyncFreshnessService, FULL_SYNC_SHARE, STALE_JOB_MS } from './sync-freshness.service';
import { SyncService } from './sync.service';
import { ProgramTimeService } from '../../common/services/program-time.service';

const prisma = new PrismaClient();
const RUN = `e2e-fresh-${Date.now()}`;
const MIN = 60_000;

const time = new ProgramTimeService({ program: { timezone: 'Asia/Kolkata' } } as never);
const dispatch = vi.fn(async () => undefined);
// Only start / findJob / latestJob / countSyncable are used; the rest of SyncService's world is not.
const sync = new SyncService(prisma as never, undefined as never, time, { dispatch } as never, undefined as never, undefined as never, undefined as never, undefined as never);
const freshness = new SyncFreshnessService(prisma as never, sync);

const studentIds: string[] = [];
let syncable = 0;

const job = (over: { status?: string; total?: number; finishedAgoMs?: number | null; createdAgoMs?: number } = {}) =>
  prisma.syncJob.create({
    data: {
      status: (over.status ?? 'COMPLETED') as never,
      mode: 'INCREMENTAL',
      trigger: 'CRON',
      totalStudents: over.total ?? syncable,
      createdAt: new Date(Date.now() - (over.createdAgoMs ?? (over.finishedAgoMs ?? 0) + 3 * MIN)),
      finishedAt: over.finishedAgoMs === null ? null : new Date(Date.now() - (over.finishedAgoMs ?? 0)),
    },
  });
const jobCount = () => prisma.syncJob.count();
const ask = (maxAgeMin = 15, trigger: 'API' | 'CRON' | 'MANUAL' = 'API', userId: string | null = null) =>
  freshness.ensureFresh({ maxAgeMs: maxAgeMin * MIN, trigger, userId });

beforeAll(async () => {
  for (let i = 0; i < 10; i++) {
    studentIds.push(
      (await prisma.student.create({ data: { name: `${RUN} ${i}`, email: `${RUN}-${i}@fresh.invalid`, leetcodeUsername: `${RUN}-${i}`, status: 'ACTIVE' } })).id,
    );
  }
  syncable = await sync.countSyncable();
});

beforeEach(async () => {
  dispatch.mockClear();
  // A clean slate for "is the data fresh?": nothing running, nothing finished lately.
  await prisma.syncJob.deleteMany({ where: { OR: [{ status: { in: ['QUEUED', 'RUNNING'] } }, { createdAt: { gt: new Date(Date.now() - 48 * 60 * MIN) } }] } });
});

afterAll(async () => {
  await prisma.syncJob.deleteMany({ where: { OR: [{ status: { in: ['QUEUED', 'RUNNING'] } }, { createdAt: { gt: new Date(Date.now() - 48 * 60 * MIN) } }] } });
  await prisma.student.deleteMany({ where: { id: { in: studentIds } } });
  await prisma.$disconnect();
});

describe('starting a sync', () => {
  it('starts one when the data has never been synced, covering every syncable student', async () => {
    const r = await ask();
    expect(r.state).toBe('STARTED');
    expect(r.job).toMatchObject({ status: 'QUEUED', mode: 'INCREMENTAL', trigger: 'API', totalStudents: syncable });
    expect(r.lastFullSync).toBeNull();
    expect(await jobCount()).toBe(1);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('a second ask while it is running joins it: no second job, no second dispatch', async () => {
    const first = await ask();
    const second = await ask();
    expect(second.state).toBe('RUNNING');
    expect(second.job!.id).toBe(first.job!.id);
    expect(await jobCount()).toBe(1);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('many simultaneous askers (ten people pressing Sync, plus two schedulers) still make exactly one job', async () => {
    // Make the dangerous moment wide: creating the job takes 40ms, so without the lock every asker has
    // already decided "nothing is running" before the first job exists. (Timing alone is not a guard:
    // on a warm connection a race can slip through by luck.)
    const realStart = sync.start.bind(sync);
    const spy = vi.spyOn(sync, 'start').mockImplementation(async (o) => {
      await new Promise((r) => setTimeout(r, 40));
      return realStart(o);
    });
    try {
      const results = await Promise.all(Array.from({ length: 12 }, (_, i) => ask(15, i % 2 ? 'CRON' : 'API')));
      expect(await jobCount()).toBe(1);
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(results.filter((r) => r.state === 'STARTED')).toHaveLength(1);
      expect(results.filter((r) => r.state === 'RUNNING')).toHaveLength(11);
      expect(new Set(results.map((r) => r.job!.id)).size).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('records who or what asked', async () => {
    const r = await ask(15, 'MANUAL', null);
    expect(r.job!.trigger).toBe('MANUAL');
    await prisma.syncJob.deleteMany({});
    const c = await ask(15, 'CRON');
    expect(c.job!.trigger).toBe('CRON');
  });
});

describe('not syncing when the data is fresh enough', () => {
  it('does nothing when a full sync finished 5 minutes ago and 15 are allowed', async () => {
    await job({ finishedAgoMs: 5 * MIN });
    const r = await ask(15);
    expect(r.state).toBe('FRESH');
    expect(r.job).toBeNull();
    expect(r.lastFullSync!.ageSeconds).toBeGreaterThanOrEqual(299);
    expect(r.lastFullSync!.ageSeconds).toBeLessThan(310);
    expect(await jobCount()).toBe(1); // just the one we made
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('syncs when the last full sync finished 20 minutes ago and 15 are allowed', async () => {
    await job({ finishedAgoMs: 20 * MIN });
    expect((await ask(15)).state).toBe('STARTED');
  });

  it('the allowed age is the caller\'s: 8 minutes for a scheduler tick, 15 for the tool', async () => {
    await job({ finishedAgoMs: 10 * MIN });
    expect((await ask(15)).state).toBe('FRESH');
    expect((await ask(8)).state).toBe('STARTED');
  });

  it('maxAge 0 means "sync now": it ignores freshness, but still joins one already running', async () => {
    await job({ finishedAgoMs: 1 * MIN });
    const forced = await freshness.ensureFresh({ maxAgeMs: 0, trigger: 'CRON' });
    expect(forced.state).toBe('STARTED');
    const again = await freshness.ensureFresh({ maxAgeMs: 0, trigger: 'CRON' });
    expect(again.state).toBe('RUNNING');
    expect(again.job!.id).toBe(forced.job!.id);
  });

  it('a sync that finished with some students failing still counts: that is the normal state (private profiles)', async () => {
    await job({ status: 'COMPLETED_WITH_ERRORS', finishedAgoMs: 2 * MIN });
    expect((await ask(15)).state).toBe('FRESH');
  });

  it('a FAILED or CANCELLED sync does not make the data fresh', async () => {
    await job({ status: 'FAILED', finishedAgoMs: 1 * MIN });
    await job({ status: 'CANCELLED', finishedAgoMs: 1 * MIN });
    expect((await ask(15)).state).toBe('STARTED');
  });
});

describe('a one-student re-sync is not a full sync', () => {
  it('does not make the programme look fresh', async () => {
    await job({ total: 1, finishedAgoMs: 1 * MIN });
    expect((await ask(15)).state).toBe('STARTED');
  });

  it('does not block a full sync while it runs', async () => {
    await job({ total: 1, status: 'RUNNING', finishedAgoMs: null, createdAgoMs: 1 * MIN });
    expect((await ask(15)).state).toBe('STARTED');
  });

  it('the line is FULL_SYNC_SHARE of the syncable students', async () => {
    const enough = Math.ceil(syncable * FULL_SYNC_SHARE);
    await job({ total: enough, finishedAgoMs: 1 * MIN });
    expect((await ask(15)).state).toBe('FRESH');
    await prisma.syncJob.deleteMany({});
    await job({ total: Math.max(1, enough - 1), finishedAgoMs: 1 * MIN });
    expect((await ask(15)).state).toBe('STARTED');
  });
});

describe('a job left RUNNING by a server restart', () => {
  it('stops blocking new syncs after the stale limit', async () => {
    await job({ status: 'RUNNING', finishedAgoMs: null, createdAgoMs: STALE_JOB_MS + 2 * MIN });
    const r = await ask(15);
    expect(r.state).toBe('STARTED');
  });

  it('but a job that is merely slow (7 minutes old) still blocks, so a long sync is never doubled', async () => {
    await job({ status: 'RUNNING', finishedAgoMs: null, createdAgoMs: 7 * MIN });
    expect((await ask(15)).state).toBe('RUNNING');
  });
});

describe('jobs abandoned by a restart', () => {
  it('are closed as FAILED once they are past the stale limit, with the reason, so the history is honest', async () => {
    const dead = await job({ status: 'RUNNING', finishedAgoMs: null, createdAgoMs: STALE_JOB_MS + 5 * MIN });
    const queued = await job({ status: 'QUEUED', finishedAgoMs: null, createdAgoMs: STALE_JOB_MS + 5 * MIN });
    await ask(15);
    for (const j of [dead, queued]) {
      const row = await prisma.syncJob.findUniqueOrThrow({ where: { id: j.id } });
      expect(row.status).toBe('FAILED');
      expect(row.error).toMatch(/Abandoned/);
      expect(row.finishedAt).not.toBeNull();
    }
  });

  it('leaves a job that is merely slow alone', async () => {
    const slow = await job({ status: 'RUNNING', finishedAgoMs: null, createdAgoMs: 8 * MIN });
    await ask(15);
    expect((await prisma.syncJob.findUniqueOrThrow({ where: { id: slow.id } })).status).toBe('RUNNING');
  });

  it('never counts an abandoned job as a finished sync', async () => {
    await job({ status: 'RUNNING', finishedAgoMs: null, createdAgoMs: STALE_JOB_MS + 5 * MIN });
    const r = await ask(15);
    expect(r.state).toBe('STARTED');
    expect(r.lastFullSync).toBeNull();
  });
});

describe('the job the "Synced X ago" label describes', () => {
  it('is the latest FULL sync even when a one-student re-sync finished more recently', async () => {
    const full = await job({ finishedAgoMs: 40 * MIN });
    await job({ total: 1, finishedAgoMs: 1 * MIN });
    expect((await freshness.latestForLabel())!.id).toBe(full.id);
  });

  it('is the running full sync while one runs', async () => {
    await job({ finishedAgoMs: 40 * MIN });
    const running = await job({ status: 'RUNNING', finishedAgoMs: null, createdAgoMs: 1 * MIN });
    expect((await freshness.latestForLabel())!.id).toBe(running.id);
  });

  it('falls back to the latest job of any kind when no full sync has ever run, and to null when none has', async () => {
    expect(await freshness.latestForLabel()).toBeNull();
    const partial = await job({ total: 1, finishedAgoMs: 1 * MIN });
    expect((await freshness.latestForLabel())!.id).toBe(partial.id);
  });
});
