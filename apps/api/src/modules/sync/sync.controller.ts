import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsArray, IsIn, IsInt, IsOptional, IsUUID, Matches, Max, Min } from 'class-validator';
import { SYNC_MODES, type SyncMode } from '@dsa/shared';

import { AllowsReadOnlyWrite, Audit, CurrentUser, Roles, type RequestUser } from '../../common/decorators';
import { MentorScopeService } from '../campuses/mentor-scope.service';
import { PaginationQueryDto } from '../../common/dto/pagination.dto';
import { SyncFreshnessService } from './sync-freshness.service';
import { SyncService } from './sync.service';

class StartSyncDto {
  @IsOptional() @IsIn(SYNC_MODES) mode?: SyncMode;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) dayKey?: string;
  @IsOptional() @IsArray() @IsUUID(undefined, { each: true }) studentIds?: string[];
}

class EnsureFreshDto {
  /** How old the last full sync may be before a new one starts. Default 15 minutes. */
  @IsOptional() @IsInt() @Min(1) @Max(240) maxAgeMinutes?: number;
}

/**
 * Pressing Sync again right after a sync should not run another: a full sync takes minutes, so one that finished
 * less than this long ago is as fresh as a new one would be. Within this gap the press just reports that sync.
 */
const MANUAL_MIN_GAP_MS = 2 * 60_000;
/** What "fresh enough" means for the tool refreshing itself while someone is looking at it. */
const DEFAULT_MAX_AGE_MINUTES = 15;

/**
 * Reprocess one historical program day.
 *
 * `dayKey` is the *business* date being corrected, never today. Recomputation reads the
 * submission mirror that is already stored, so this fetches nothing from LeetCode and
 * cannot invent, move or overwrite a submission — it only re-derives the results for that
 * one day from data that is already there.
 */
class BackfillDayDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'dayKey must be formatted YYYY-MM-DD' })
  dayKey!: string;
}

@ApiTags('Sync')
@ApiBearerAuth()
@Controller('sync')
export class SyncController {
  constructor(
    private readonly sync: SyncService,
    private readonly freshness: SyncFreshnessService,
    private readonly mentorScope: MentorScopeService,
  ) {}

  // Refreshing the data a view-only user is looking at is not an edit: it only re-reads LeetCode.
  @Post()
  @AllowsReadOnlyWrite()
  @Roles('ADMIN', 'MENTOR')
  @Audit('SYNC_STARTED', 'SyncJob')
  @ApiOperation({
    summary: 'Start a sync. Returns immediately; poll the job for progress.',
    description:
      'An ordinary full sync never runs twice at once: if one is already running, or one finished in the last ' +
      '2 minutes, that job is returned instead of starting another. A run for chosen students, another day or a ' +
      'full re-read is always started as asked.',
  })
  async start(@Body() dto: StartSyncDto, @CurrentUser() user: RequestUser) {
    const ordinary = !dto.studentIds?.length && !dto.dayKey && (dto.mode ?? 'INCREMENTAL') === 'INCREMENTAL';
    if (ordinary) {
      const result = await this.freshness.ensureFresh({ maxAgeMs: MANUAL_MIN_GAP_MS, trigger: 'MANUAL', userId: user.id });
      return result.job ?? (await this.freshness.latestForLabel());
    }
    return this.sync.start({
      mode: dto.mode ?? 'INCREMENTAL',
      trigger: 'MANUAL',
      dayKey: dto.dayKey,
      studentIds: dto.studentIds,
      userId: user.id,
    });
  }

  /**
   * Recalculate one past day — the supported answer to "the assignment was added late".
   *
   * Deliberately separate from `POST /sync`: a sync talks to LeetCode and refreshes recent
   * history, while this re-derives one stated day from submissions already mirrored. It
   * touches no other date, and it is safe to run repeatedly.
   */
  @Post('backfill')
  @Roles('ADMIN', 'MENTOR')
  @Audit('SYNC_BACKFILL', 'SyncJob')
  @ApiOperation({
    summary: 'Recalculate one historical day from already-synced submissions',
    description:
      'Use after entering an assignment for a past date. Resolves that date\'s assignments, ' +
      'their campus and batch audience, the eligible students, and the submissions inside ' +
      'the assignment lookback window — then rewrites that day\'s results and leaderboards. ' +
      'No other date is altered and nothing is fetched from LeetCode.',
  })
  backfill(@Body() dto: BackfillDayDto) {
    return this.sync.backfillDay(dto.dayKey);
  }

  @Post('retry-failed')
  @Roles('ADMIN', 'MENTOR')
  @Audit('SYNC_RETRY', 'SyncJob')
  @ApiOperation({ summary: 'Retry only the students whose last sync failed retryably' })
  retryFailed(@CurrentUser() user: RequestUser) {
    return this.sync.start({ mode: 'RETRY_FAILED', trigger: 'RETRY', userId: user.id });
  }

  @Get('jobs')
  @ApiOperation({ summary: 'Sync history' })
  listJobs(@Query() query: PaginationQueryDto) {
    return this.sync.listJobs(query.page, query.pageSize);
  }

  /**
   * Called by the tool itself while someone has it open: sync only if the data is older than
   * `maxAgeMinutes` and no sync is running. Safe to call as often as you like; it never starts two.
   */
  @Post('ensure-fresh')
  @HttpCode(200)
  @AllowsReadOnlyWrite()
  @Roles('ADMIN', 'MENTOR')
  @ApiOperation({ summary: 'Sync only if the data is older than maxAgeMinutes and no sync is already running' })
  ensureFresh(@Body() dto: EnsureFreshDto, @CurrentUser() user: RequestUser) {
    return this.freshness.ensureFresh({
      maxAgeMs: (dto.maxAgeMinutes ?? DEFAULT_MAX_AGE_MINUTES) * 60_000,
      trigger: 'API',
      userId: user.id,
    });
  }

  @Get('latest')
  @ApiOperation({ summary: 'The job the "Synced X ago" label describes: the running or latest FULL sync' })
  latest() {
    return this.freshness.latestForLabel();
  }

  @Get('queue')
  @ApiOperation({ summary: 'Queue health and depth' })
  queue() {
    return this.sync.queueHealth();
  }

  @Get('jobs/:id')
  @ApiOperation({ summary: 'A single sync job, including live progress' })
  job(@Param('id', ParseUUIDPipe) id: string) {
    return this.sync.findJob(id);
  }

  @Get('jobs/:id/items')
  @ApiOperation({ summary: 'Per-student outcomes for a sync job' })
  async items(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: RequestUser) {
    return this.sync.jobItems(id, await this.mentorScope.allowedCampusIds(user));
  }

  @Post('jobs/:id/cancel')
  @Roles('ADMIN')
  @Audit('SYNC_CANCELLED', 'SyncJob')
  @ApiOperation({ summary: 'Mark a job cancelled' })
  cancel(@Param('id', ParseUUIDPipe) id: string) {
    return this.sync.cancel(id);
  }
}
