/**
 * Keeping the data fresh without ever syncing twice at once.
 *
 * Everything that wants fresh data (a scheduler tick, the tool noticing its data is old while someone
 * is looking at it, the Sync button) asks the same question here: "is the data fresh enough, is a sync
 * already running, or should one start?" The answer is one of:
 *
 *  * `FRESH`: a full sync finished recently enough. Nothing is started.
 *  * `RUNNING`: a full sync is already in progress. Nothing is started; the caller can follow that one.
 *  * `STARTED`: neither, so one job was created.
 *
 * Why this exists: before it, every trigger started its own job. A scheduled run and a pressed button
 * could overlap (one did, for three minutes, on 11 Dec), doubling the load on LeetCode, and nothing
 * stopped ten people pressing Sync from queuing ten syncs. With one place that decides, any number of
 * triggers can fire (GitHub, a free external scheduler, every open browser tab) and at most one sync
 * runs, with the frequency set by `maxAge` rather than by how many things happen to ask.
 *
 * What counts as a "full" sync: a job that covered at least `FULL_SYNC_SHARE` of the students an
 * ordinary run covers. A re-sync of one student's row is a real sync job, but it says nothing about
 * whether the whole programme is fresh, so it neither satisfies freshness nor blocks a full one.
 *
 * Single instance: the check-then-create step is serialised with an in-process lock. That is enough
 * because the API runs as one instance; a second instance would need a database lock instead.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { SyncJobSummary } from '@dsa/shared';
import type { SyncTrigger } from '@prisma/client';

import { PrismaService } from '../../infra/prisma/prisma.service';
import { SyncService } from './sync.service';

/** A job covering at least this share of the syncable students counts as a full sync. */
export const FULL_SYNC_SHARE = 0.8;

/**
 * A job still QUEUED/RUNNING after this long is treated as dead (the server restarted mid-job, which
 * leaves the row RUNNING forever) and no longer blocks a new sync. A full sync takes 3 to 7 minutes.
 */
export const STALE_JOB_MS = 20 * 60 * 1000;

export type FreshnessState = 'FRESH' | 'RUNNING' | 'STARTED';

export interface FreshnessResult {
  state: FreshnessState;
  /** The job that was started or is running; `null` when the data was already fresh. */
  job: SyncJobSummary | null;
  /** The most recent finished full sync, so a caller can say how old the data is. */
  lastFullSync: { jobId: string; finishedAt: string; ageSeconds: number } | null;
}

const TERMINAL_OK = ['COMPLETED', 'COMPLETED_WITH_ERRORS'] as const;

@Injectable()
export class SyncFreshnessService {
  private readonly logger = new Logger(SyncFreshnessService.name);
  /** Serialises check-then-create so two simultaneous callers cannot both start a job. */
  private lock: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly prisma: PrismaService,
    private readonly sync: SyncService,
  ) {}

  /**
   * Start a sync only if the data is older than `maxAgeMs` and none is running.
   * `maxAgeMs: 0` means "I want a sync now": no finished sync is ever young enough, but it still joins one
   * that is already running.
   */
  async ensureFresh(options: {
    maxAgeMs: number;
    trigger: SyncTrigger;
    userId?: string | null;
  }): Promise<FreshnessResult> {
    return this.exclusive(async () => {
      await this.closeAbandonedJobs();
      const minStudents = await this.fullSyncThreshold();
      const now = Date.now();

      const running = await this.findRunningFull(minStudents, now);
      const last = await this.findLastFull(minStudents);
      const lastFullSync = last
        ? {
            jobId: last.id,
            finishedAt: last.finishedAt!.toISOString(),
            ageSeconds: Math.max(0, Math.round((now - last.finishedAt!.getTime()) / 1000)),
          }
        : null;

      if (running) return { state: 'RUNNING', job: running, lastFullSync };

      if (last && now - last.finishedAt!.getTime() < options.maxAgeMs) {
        return { state: 'FRESH', job: null, lastFullSync };
      }

      const job = await this.sync.start({ mode: 'INCREMENTAL', trigger: options.trigger, userId: options.userId ?? null });
      this.logger.log(
        `Started sync ${job.id} (${options.trigger}); ` +
          (lastFullSync ? `the last full sync was ${Math.round(lastFullSync.ageSeconds / 60)} min ago` : 'there was no earlier full sync'),
      );
      return { state: 'STARTED', job, lastFullSync };
    });
  }

  /**
   * The job the "Synced X ago" label should describe: a full sync that is running, else the most
   * recent finished full sync, else (nothing full has ever run) the most recent job of any kind.
   * Without this, re-syncing one student's row made the label say "Synced just now" for everyone.
   */
  async latestForLabel(): Promise<SyncJobSummary | null> {
    const minStudents = await this.fullSyncThreshold();
    const running = await this.findRunningFull(minStudents, Date.now());
    if (running) return running;
    const last = await this.findLastFull(minStudents);
    if (last) return this.sync.findJob(last.id);
    return this.sync.latestJob();
  }

  // ---------------------------------------------------------------------------------------------

  /**
   * Mark jobs that were left QUEUED/RUNNING by a restart (or a stall) as FAILED, so the history says what
   * happened instead of showing a sync "running" for days. They already stopped blocking new syncs after
   * `STALE_JOB_MS`; this makes the record honest too. A deploy restarts the server and kills any sync in
   * flight, so this does happen: one was found stuck for 45 minutes on 12 Dec.
   */
  private async closeAbandonedJobs(): Promise<void> {
    const cutoff = new Date(Date.now() - STALE_JOB_MS);
    const closed = await this.prisma.syncJob.updateMany({
      where: { status: { in: ['QUEUED', 'RUNNING'] }, createdAt: { lt: cutoff } },
      data: {
        status: 'FAILED',
        finishedAt: new Date(),
        error: 'Abandoned: the server restarted or the job stalled before it could finish.',
      },
    });
    if (closed.count > 0) this.logger.warn(`Closed ${closed.count} abandoned sync job(s) left running by a restart`);
  }

  private async fullSyncThreshold(): Promise<number> {
    return Math.max(1, Math.ceil((await this.sync.countSyncable()) * FULL_SYNC_SHARE));
  }

  private async findRunningFull(minStudents: number, now: number): Promise<SyncJobSummary | null> {
    const job = await this.prisma.syncJob.findFirst({
      where: {
        status: { in: ['QUEUED', 'RUNNING'] },
        totalStudents: { gte: minStudents },
        createdAt: { gt: new Date(now - STALE_JOB_MS) },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    return job ? this.sync.findJob(job.id) : null;
  }

  private findLastFull(minStudents: number) {
    return this.prisma.syncJob.findFirst({
      where: { status: { in: [...TERMINAL_OK] }, totalStudents: { gte: minStudents }, finishedAt: { not: null } },
      orderBy: { finishedAt: 'desc' },
      select: { id: true, finishedAt: true },
    });
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => undefined);
    return run;
  }
}
