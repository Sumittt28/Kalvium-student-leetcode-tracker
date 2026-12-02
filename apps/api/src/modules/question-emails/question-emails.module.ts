import { Module } from '@nestjs/common';

import { QuestionEmailsController } from './question-emails.controller';
import { QuestionEmailsService } from './question-emails.service';

@Module({
  controllers: [QuestionEmailsController],
  providers: [QuestionEmailsService],
})
export class QuestionEmailsModule {}
