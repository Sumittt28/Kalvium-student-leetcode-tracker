import { Module } from '@nestjs/common';

import { CampusesModule } from '../campuses/campuses.module';
import { PaceModule } from '../pace/pace.module';
import { SubmissionTimelineController } from './submission-timeline.controller';
import { SubmissionTimelineService } from './submission-timeline.service';

@Module({
  // MentorScopeService: a mentor only sees students at their own campuses. PaceService: the problem difficulty lookup.
  imports: [CampusesModule, PaceModule],
  controllers: [SubmissionTimelineController],
  providers: [SubmissionTimelineService],
})
export class SubmissionTimelineModule {}
