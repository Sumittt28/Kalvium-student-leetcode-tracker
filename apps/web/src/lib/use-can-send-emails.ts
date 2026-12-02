'use client';

import { useQuery } from '@tanstack/react-query';

import { api } from '@/lib/api';

/**
 * Whether the signed-in user may open Question Emails. A per-person switch an admin grants (not a
 * role); the API checks it on every request, so this only decides what to *show*. False while the
 * profile is loading.
 */
export function useCanSendEmails(): boolean {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });
  return me.data?.canSendEmails === true;
}
