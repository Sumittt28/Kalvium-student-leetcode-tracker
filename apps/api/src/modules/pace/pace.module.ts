import { Module } from '@nestjs/common';

import { CampusesModule } from '../campuses/campuses.module';
import { PaceController } from './pace.controller';
import { PaceService } from './pace.service';

@Module({
  // MentorScopeService: a mentor may only read and review flags of students at their own campuses.
  imports: [CampusesModule],
  controllers: [PaceController],
  providers: [PaceService],
  exports: [PaceService],
})
export class PaceModule {}
