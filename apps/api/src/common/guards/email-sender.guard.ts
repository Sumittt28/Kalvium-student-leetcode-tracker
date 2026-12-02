import { CanActivate, ExecutionContext, ForbiddenException, Injectable, Logger } from '@nestjs/common';

import type { RequestUser } from '../decorators';

/**
 * Only people an admin has switched "can send emails" on for may use the Question Emails routes.
 *
 * It is deliberately a per-person switch and not a role: the senders are a handful of named people,
 * and on a day one of them is away an admin can hand it to someone else without changing what that
 * person may otherwise see or edit. It is checked against the database on every request (the user is
 * re-read by `JwtStrategy`), so switching it off takes effect at once.
 */
@Injectable()
export class EmailSenderGuard implements CanActivate {
  private readonly logger = new Logger(EmailSenderGuard.name);

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{ user?: RequestUser }>();
    const user = request.user;
    if (user?.canSendEmails === true && user.role !== 'STUDENT') return true;

    this.logger.warn(`Question Emails denied: ${user?.email ?? 'unknown'} has no sender permission`);
    throw new ForbiddenException(
      'You do not have permission to prepare question emails. Ask an admin to turn it on for you.',
    );
  }
}
