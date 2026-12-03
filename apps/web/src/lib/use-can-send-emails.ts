'use client';

import { useQuery } from '@tanstack/react-query';
import { canPrepareQuestionEmails } from '@dsa/shared';

import { api } from '@/lib/api';

/**
 * Whether the signed-in user may open Question Emails: every admin, plus anyone an admin switched
 * "can send emails" on for. The API checks the same rule on every request, so this only decides what
 * to *show*. False while the profile is loading.
 */
export function useCanSendEmails(): boolean {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });
  return canPrepareQuestionEmails(me.data);
}
