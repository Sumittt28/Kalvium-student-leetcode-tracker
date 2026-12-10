import { BadRequestException, Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, Matches } from 'class-validator';

import { Audit, Roles } from '../../common/decorators';
import { PaceService } from './pace.service';

class RecomputePaceDto {
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'day must be a YYYY-MM-DD date' })
  day?: string;
}

/**
 * Pace review. Mentors and admins read the flags through Campus Analysis; this controller is only
 * the manual "recompute now" lever. The flags are informational and change no score.
 */
@ApiTags('Pace review')
@ApiBearerAuth()
@Controller('pace-flags')
export class PaceController {
  constructor(private readonly pace: PaceService) {}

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
