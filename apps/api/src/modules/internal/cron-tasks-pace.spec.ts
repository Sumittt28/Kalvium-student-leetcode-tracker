import { describe, expect, it, vi } from 'vitest';

import { CronTasksService } from './cron-tasks.service';

/**
 * The pace flags are informational. What matters about wiring them to the sync is what they must
 * NOT do: delay it for no reason, or turn a good sync into a failed one.
 */
function build(syncResult: { newSubmissions: number } | null, pace: { recompute: ReturnType<typeof vi.fn> }) {
  const sync = {
    runToCompletion: vi.fn(async () => (syncResult ? { status: 'COMPLETED', succeededStudents: 1, totalStudents: 1, ...syncResult } : null)),
  };
  const service = new CronTasksService(
    sync as never, {} as never, {} as never, { log: vi.fn() } as never, {} as never, {} as never, {} as never, {} as never,
    pace as never, {} as never,
  );
  return { service, sync };
}

describe('CronTasksService: pace flags after a sync', () => {
  it('refreshes the flags when the sync brought in new submissions, with a bounded number of lookups', async () => {
    const pace = { recompute: vi.fn(async () => ({ asOf: '2026-12-10' })) };
    const { service } = build({ newSubmissions: 12 }, pace);
    await service.runSync();
    expect(pace.recompute).toHaveBeenCalledTimes(1);
    expect(pace.recompute).toHaveBeenCalledWith(undefined, { maxLookups: 60 });
  });

  it('does nothing extra when the sync found nothing new', async () => {
    const pace = { recompute: vi.fn() };
    const { service } = build({ newSubmissions: 0 }, pace);
    await service.runSync();
    expect(pace.recompute).not.toHaveBeenCalled();
  });

  it('never turns a good sync into a failed one: a pace failure is swallowed', async () => {
    const pace = { recompute: vi.fn(async () => { throw new Error('database is busy'); }) };
    const { service } = build({ newSubmissions: 5 }, pace);
    await expect(service.runSync()).resolves.toMatchObject({ status: 'COMPLETED', newSubmissions: 5 });
  });

  it('runPaceFlags reports a failure as null instead of throwing', async () => {
    const pace = { recompute: vi.fn(async () => { throw new Error('boom'); }) };
    const { service } = build(null, pace);
    await expect(service.runPaceFlags()).resolves.toBeNull();
  });

  it('skips the flags when there was nothing to sync at all', async () => {
    const pace = { recompute: vi.fn() };
    const { service } = build(null, pace);
    await expect(service.runSync()).resolves.toBeNull();
    expect(pace.recompute).not.toHaveBeenCalled();
  });
});
