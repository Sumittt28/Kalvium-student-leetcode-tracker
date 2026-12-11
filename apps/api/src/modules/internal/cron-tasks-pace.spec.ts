import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { CronTasksService } from './cron-tasks.service';

/**
 * Two promises about how the scheduled sync and the pace flags fit together.
 *
 *  1. The blocking scheduled sync JOINS a sync that is already running instead of starting a second one.
 *  2. The pace flags are refreshed after ANY sync that brought in new submissions, however it was started
 *     (a scheduler, the tool refreshing itself, the Sync button), and a failure there never touches the sync.
 */
function build(options: { job?: { id: string } | null; waited?: Record<string, unknown>; pace?: { recompute: ReturnType<typeof vi.fn> } } = {}) {
  const listeners: ((job: { newSubmissions: number }) => Promise<void> | void)[] = [];
  const sync = {
    onJobFinished: vi.fn((l) => listeners.push(l)),
    waitForJob: vi.fn(async () => ({ status: 'COMPLETED', succeededStudents: 1, totalStudents: 1, newSubmissions: 0, ...options.waited })),
    start: vi.fn(),
    runToCompletion: vi.fn(),
  };
  const freshness = {
    ensureFresh: vi.fn(async () => {
      if (options.job === null) throw new NotFoundException('No active students to sync. Import students first.');
      return { state: 'STARTED', job: options.job ?? { id: 'job-1' }, lastFullSync: null };
    }),
  };
  const pace = options.pace ?? { recompute: vi.fn(async () => ({ asOf: '2026-12-11' })) };
  const service = new CronTasksService(
    sync as never, {} as never, {} as never, { log: vi.fn() } as never, {} as never, {} as never, {} as never, {} as never,
    pace as never, {} as never, freshness as never,
  );
  return { service, sync, freshness, pace, listeners };
}

describe('CronTasksService.runSync joins instead of doubling up', () => {
  it('asks the freshness service for a sync now (maxAge 0, CRON) and waits for THAT job', async () => {
    const { service, sync, freshness } = build();
    await service.runSync();
    expect(freshness.ensureFresh).toHaveBeenCalledWith({ maxAgeMs: 0, trigger: 'CRON' });
    expect(sync.waitForJob).toHaveBeenCalledWith('job-1');
    expect(sync.start).not.toHaveBeenCalled();           // never starts a job of its own
    expect(sync.runToCompletion).not.toHaveBeenCalled();
  });

  it('returns the finished job', async () => {
    const { service } = build({ waited: { newSubmissions: 7 } });
    await expect(service.runSync()).resolves.toMatchObject({ status: 'COMPLETED', newSubmissions: 7 });
  });

  it('answers null, not an error, when there is nothing to sync yet', async () => {
    const { service, sync } = build({ job: null });
    await expect(service.runSync()).resolves.toBeNull();
    expect(sync.waitForJob).not.toHaveBeenCalled();
  });
});

describe('CronTasksService: the pace flags follow any finished sync', () => {
  it('registers once at start-up', () => {
    const { service, sync } = build();
    service.onModuleInit();
    expect(sync.onJobFinished).toHaveBeenCalledTimes(1);
  });

  it('refreshes the flags when the finished sync brought in new submissions, with a bounded number of lookups', async () => {
    const { service, listeners, pace } = build();
    service.onModuleInit();
    await listeners[0]!({ newSubmissions: 12 });
    expect(pace.recompute).toHaveBeenCalledTimes(1);
    expect(pace.recompute).toHaveBeenCalledWith(undefined, { maxLookups: 60 });
  });

  it('does nothing extra when the sync found nothing new', async () => {
    const { service, listeners, pace } = build();
    service.onModuleInit();
    await listeners[0]!({ newSubmissions: 0 });
    expect(pace.recompute).not.toHaveBeenCalled();
  });

  it('a pace failure is swallowed: it can never turn a good sync into a failed one', async () => {
    const { service, listeners } = build({ pace: { recompute: vi.fn(async () => { throw new Error('database is busy'); }) } });
    service.onModuleInit();
    await expect(listeners[0]!({ newSubmissions: 5 })).resolves.toBeUndefined();
  });

  it('runPaceFlags reports a failure as null instead of throwing', async () => {
    const { service } = build({ pace: { recompute: vi.fn(async () => { throw new Error('boom'); }) } });
    await expect(service.runPaceFlags()).resolves.toBeNull();
  });
});
