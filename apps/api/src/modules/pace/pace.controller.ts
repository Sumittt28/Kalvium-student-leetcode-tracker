import { BadRequestException, Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { PACE_REVIEW_NOTE_MAX, type PaceReviewStatus } from '@dsa/shared';

import { AllowsReadOnlyWrite, Audit, CurrentUser, Roles, type RequestUser } from '../../common/decorators';
import { MentorScopeService } from '../campuses/mentor-scope.service';
import { PaceService } from './pace.service';

class RecomputePaceDto {
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'day must be a YYYY-MM-DD date' })
  day?: string;
}

class ReviewPaceDto {
  @IsIn(['OPEN', 'REVIEWED', 'FALSE_POSITIVE', 'CONFIRMED'])
  status!: PaceReviewStatus;

  @IsOptional()
  @IsString()
  @MaxLength(PACE_REVIEW_NOTE_MAX)
  note?: string;
}

/**
 * Pace review: the flags themselves are read through Campus Analysis; this controller holds the
 * per-student history, the decision a mentor records, and the manual "recompute now" lever.
 *
 * Who may do what:
 *  * Reading a student's flags and recording a decision: **ADMIN and MENTOR**, and a mentor only
 *    for students at their own campuses (a student outside them answers "not found", exactly as
 *    elsewhere). A read-only VIEWER and a student cannot reach either.
 *  * Recording a decision is a *write* a view-only mentor would normally be refused, so that one
 *    route opts in with `@AllowsReadOnlyWrite()`. It is the narrow exception that lets the people
 *    who talk to the students act on what they find; nothing else here is opened up.
 *  * Recompute: ADMIN only.
 *
 * None of it changes a score, band, rate or streak.
 */
@ApiTags('Pace review')
@ApiBearerAuth()
@Controller('pace-flags')
export class PaceController {
  constructor(
    private readonly pace: PaceService,
    private readonly mentorScope: MentorScopeService,
  ) {}

  @Get('students/:studentId')
  @Roles('ADMIN', 'MENTOR')
  @ApiOperation({ summary: "A student's pace flags, newest first, with the evidence and any review" })
  async forStudent(@CurrentUser() user: RequestUser, @Param('studentId', ParseUUIDPipe) studentId: string) {
    await this.mentorScope.assertStudentVisible(user, studentId);
    return { flags: await this.pace.historyFor(studentId) };
  }

  @Post(':flagId/review')
  @HttpCode(200)
  @Roles('ADMIN', 'MENTOR')
  @AllowsReadOnlyWrite()
  @Audit('PACE_FLAG_REVIEWED', 'PaceFlag')
  @ApiOperation({ summary: 'Record a decision on a flag: Reviewed, False positive, Confirmed, or reopen it (OPEN)' })
  async review(
    @CurrentUser() user: RequestUser,
    @Param('flagId', ParseUUIDPipe) flagId: string,
    @Body() dto: ReviewPaceDto,
  ) {
    await this.mentorScope.assertStudentVisible(user, await this.pace.studentIdOf(flagId));
    return this.pace.review(flagId, { id: user.id, name: user.name }, { status: dto.status, note: dto.note });
  }

  @Post('recompute')
  @HttpCode(200)
  @Roles('ADMIN')
  @Audit('PACE_FLAGS_RECOMPUTED', 'System')
  @ApiOperation({ summary: 'Recompute the pace flags for a day (default today). Safe to repeat.' })
  async recompute(@Body() dto: RecomputePaceDto) {
    if (dto.day && Number.isNaN(Date.parse(`${dto.day}T00:00:00Z`))) throw new BadRequestException('Not a real date.');
    return this.pace.recompute(dto.day);
  }
}
