import { BadRequestException, Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';

import { CurrentUser, Roles, type RequestUser } from '../../common/decorators';
import { MentorScopeService } from '../campuses/mentor-scope.service';
import { SubmissionTimelineService } from './submission-timeline.service';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A student's submissions for one day, in order, with the time between each. Plain data: it judges
 * nothing. Mentors and admins only; a mentor sees only students at their own campuses (anyone else
 * answers "not found"). Read-only, so no view-only exception is needed.
 */
@ApiTags('Submission timeline')
@ApiBearerAuth()
@Controller('submission-timeline')
export class SubmissionTimelineController {
  constructor(
    private readonly timeline: SubmissionTimelineService,
    private readonly mentorScope: MentorScopeService,
  ) {}

  @Get('students/:studentId')
  @Roles('ADMIN', 'MENTOR')
  @ApiOperation({ summary: "One student's submissions on a day, in order, with the gap since the previous one" })
  @ApiQuery({ name: 'day', required: false, example: '2026-12-09', description: 'Defaults to the latest day with submissions' })
  async forStudent(
    @CurrentUser() user: RequestUser,
    @Param('studentId', ParseUUIDPipe) studentId: string,
    @Query('day') day?: string,
  ) {
    if (day !== undefined && (!DAY.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`)))) {
      throw new BadRequestException('day must be a real YYYY-MM-DD date.');
    }
    await this.mentorScope.assertStudentVisible(user, studentId);
    return this.timeline.forStudentDay(studentId, day);
  }
}
