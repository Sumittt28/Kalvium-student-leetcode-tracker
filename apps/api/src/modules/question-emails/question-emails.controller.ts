import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { QuestionEmailConfig } from '@dsa/shared';
import { IsBoolean, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

import { AllowsReadOnlyWrite, Audit, CurrentUser, Roles, type RequestUser } from '../../common/decorators';
import { EmailSenderGuard } from '../../common/guards/email-sender.guard';
import { QuestionEmailsService, type MarkAction } from './question-emails.service';

class MarkEmailDto {
  @IsString() @MaxLength(10) dayKey!: string;
  @IsString() @MaxLength(60) groupKey!: string;
  @IsString() @MaxLength(30) batchKey!: string;
  @IsIn(['DRAFT_CREATED', 'SENT', 'CLEAR_DRAFT', 'CLEAR_SENT']) action!: MarkAction;
}

class UpdateSenderDto {
  @IsOptional() @IsBoolean() canSendEmails?: boolean;
  @IsOptional() @IsString() @MaxLength(120) emailSignOffTitle?: string | null;
}

class MyTitleDto {
  @IsString() @MaxLength(120) emailSignOffTitle!: string;
}

/**
 * Question Emails.
 *
 * Reading the day's emails and recording a draft or a send needs the per-person "can send emails"
 * switch (`EmailSenderGuard`); a view-only mentor with that switch may do exactly these writes and
 * nothing else (`@AllowsReadOnlyWrite` on those routes only). Managing who may send, and the
 * settings, is admin-only.
 */
@ApiTags('Question Emails')
@ApiBearerAuth()
@Controller('question-emails')
export class QuestionEmailsController {
  constructor(private readonly service: QuestionEmailsService) {}

  @Get('day')
  @UseGuards(EmailSenderGuard)
  @ApiOperation({ summary: "The day's question emails, grouped by cluster, with recipients and status" })
  day(@CurrentUser() user: RequestUser, @Query('dayKey') dayKey: string) {
    return this.service.day(user, dayKey);
  }

  @Post('mark')
  @UseGuards(EmailSenderGuard)
  @AllowsReadOnlyWrite()
  @Audit('QUESTION_EMAIL_MARKED', 'QuestionEmailLog')
  @ApiOperation({ summary: 'Record that a draft was created, or that an email was sent (or undo either)' })
  mark(@CurrentUser() user: RequestUser, @Body() dto: MarkEmailDto) {
    return this.service.mark(user, dto);
  }

  @Patch('me')
  @UseGuards(EmailSenderGuard)
  @AllowsReadOnlyWrite()
  @ApiOperation({ summary: 'Set my own sign-off line' })
  setMyTitle(@CurrentUser() user: RequestUser, @Body() dto: MyTitleDto) {
    return this.service.setMyTitle(user.id, dto.emailSignOffTitle);
  }

  @Get('settings')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Always-To list, Cc list, subject template and default sign-off' })
  settings() {
    return this.service.getConfig();
  }

  @Put('settings')
  @Roles('ADMIN')
  @Audit('QUESTION_EMAIL_SETTINGS_UPDATED', 'Setting')
  @ApiOperation({ summary: 'Update the question-email settings' })
  saveSettings(@Body() body: Partial<QuestionEmailConfig>) {
    return this.service.saveConfig(body);
  }

  @Get('senders')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Everyone who could be allowed to send, and whether they are' })
  senders() {
    return this.service.listSenders();
  }

  @Patch('senders/:userId')
  @Roles('ADMIN')
  @Audit('QUESTION_EMAIL_SENDER_UPDATED', 'User')
  @ApiOperation({ summary: 'Allow or stop someone sending question emails; set their sign-off line' })
  updateSender(@Param('userId', ParseUUIDPipe) userId: string, @Body() dto: UpdateSenderDto) {
    return this.service.updateSender(userId, dto);
  }
}
