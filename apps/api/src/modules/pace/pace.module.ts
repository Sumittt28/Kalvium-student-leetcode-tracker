import { Module } from '@nestjs/common';

import { PaceController } from './pace.controller';
import { PaceService } from './pace.service';

@Module({
  controllers: [PaceController],
  providers: [PaceService],
  exports: [PaceService],
})
export class PaceModule {}
