import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { EmailSenderGuard } from './email-sender.guard';

const ctx = (user: unknown) =>
  ({ switchToHttp: () => ({ getRequest: () => ({ user }) }) }) as never;

describe('EmailSenderGuard', () => {
  const guard = new EmailSenderGuard();

  it('lets a person with the switch on through, whatever their role', () => {
    expect(guard.canActivate(ctx({ role: 'MENTOR', canSendEmails: true }))).toBe(true);
    expect(guard.canActivate(ctx({ role: 'VIEWER', canSendEmails: true }))).toBe(true);
    expect(guard.canActivate(ctx({ role: 'ADMIN', canSendEmails: true }))).toBe(true);
  });

  it('lets every admin through automatically, even with the switch off or never set', () => {
    expect(guard.canActivate(ctx({ role: 'ADMIN', canSendEmails: false }))).toBe(true);
    expect(guard.canActivate(ctx({ role: 'ADMIN' }))).toBe(true);
    expect(guard.canActivate(ctx({ role: 'ADMIN', canSendEmails: undefined }))).toBe(true);
  });

  it('still refuses non-admins unless an admin switched it on for them', () => {
    expect(() => guard.canActivate(ctx({ role: 'MENTOR', canSendEmails: false }))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(ctx({ role: 'MENTOR' }))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(ctx({ role: 'VIEWER' }))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(ctx(undefined))).toThrow(ForbiddenException);
  });

  it('never lets a student through, even if the flag were somehow set', () => {
    expect(() => guard.canActivate(ctx({ role: 'STUDENT', canSendEmails: true }))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(ctx({ role: 'STUDENT' }))).toThrow(ForbiddenException);
  });
});
