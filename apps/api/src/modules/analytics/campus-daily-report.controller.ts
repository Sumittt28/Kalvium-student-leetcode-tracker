import { BadRequestException, Controller, Get, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { CampusCategory } from '@dsa/shared';

import { CurrentUser, Roles, type RequestUser } from '../../common/decorators';
import { CampusDailyReportService } from './campus-daily-report.service';

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The optional first day. Absent means "since tracking began". It must be a real date and not after
 * `asOf`: a range that ends before it starts is a mistake to report, not an empty result to return.
 */
function parseFrom(from: string | undefined, asOf: string): string | null {
  if (!from) return null;
  if (!DAY_KEY.test(from) || Number.isNaN(Date.parse(`${from}T00:00:00Z`))) {
    throw new BadRequestException('from must be a real date in YYYY-MM-DD format.');
  }
  if (from > asOf) throw new BadRequestException(`from (${from}) is after asOf (${asOf}).`);
  return from;
}

function parseAsOf(asOf: string | undefined): string {
  if (!asOf) throw new BadRequestException('asOf is required, as YYYY-MM-DD.');
  if (!DAY_KEY.test(asOf)) throw new BadRequestException('asOf must be in YYYY-MM-DD format.');
  return asOf;
}

@ApiTags('Campus analysis')
@ApiBearerAuth()
@Controller('campus-analysis/daily-report')
export class CampusDailyReportController {
  constructor(private readonly report: CampusDailyReportService) {}

  @Get()
  @Roles('ADMIN', 'MENTOR', 'VIEWER')
  @ApiOperation({
    summary: 'The wide, date-wise Coding-Hours submission matrix up to an as-of date',
    description:
      'One row per active student across the campuses this caller may see, one column per day with real ' +
      'DailyStatus data. campus/batch/squad/category/search narrow which rows are returned; the underlying ' +
      'data — and every other Coding-Hours screen reading it — is unchanged.',
  })
  get(
    @CurrentUser() user: RequestUser,
    @Query('asOf') asOf: string | undefined,
    @Query('from') from: string | undefined,
    @Query('campus') campus: string | undefined,
    @Query('batch') batch: string | undefined,
    @Query('squad') squad: string | undefined,
    @Query('category') category: string | undefined,
    @Query('search') search: string | undefined,
  ) {
    const resolvedAsOf = parseAsOf(asOf);
    return this.report.buildReport(user, resolvedAsOf, {
      from: parseFrom(from, resolvedAsOf),
      campusId: campus || null,
      batch: batch || null,
      squad: squad || null,
      category: (category as CampusCategory) || null,
      search: search || null,
    });
  }

  @Get('export')
  @Roles('ADMIN', 'MENTOR', 'VIEWER')
  @ApiOperation({ summary: 'Download the current report view as an .xlsx workbook' })
  async export(
    @CurrentUser() user: RequestUser,
    @Query('asOf') asOf: string | undefined,
    @Query('from') from: string | undefined,
    @Query('campus') campus: string | undefined,
    @Query('batch') batch: string | undefined,
    @Query('squad') squad: string | undefined,
    @Query('category') category: string | undefined,
    @Query('search') search: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const resolvedAsOf = parseAsOf(asOf);
    const resolvedFrom = parseFrom(from, resolvedAsOf);
    const buffer = await this.report.buildWorkbook(user, resolvedAsOf, {
      from: resolvedFrom,
      campusId: campus || null,
      batch: batch || null,
      squad: squad || null,
      category: (category as CampusCategory) || null,
      search: search || null,
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="campus-analysis-report-${resolvedFrom ? `${resolvedFrom}_to_` : ''}${resolvedAsOf}.xlsx"`);
    res.send(buffer);
  }
}
