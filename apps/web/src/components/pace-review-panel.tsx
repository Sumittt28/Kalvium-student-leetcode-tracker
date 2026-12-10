'use client';

/**
 * Pace review, on a student's page: the "unusually fast accepts" flags with the evidence behind
 * them, and the three decisions a mentor can record.
 *
 * Mentors and admins only. Nothing here changes a score, band, rate or streak, and students never
 * see it. It renders nothing at all for anyone else, and nothing for a student with no flags.
 */

import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  PACE_DEFINITION,
  PACE_REVIEW_DECISIONS,
  PACE_REVIEW_NOTE_MAX,
  PACE_STATUS_HELP,
  PACE_STATUS_LABEL,
  PACE_TIER_LABEL,
} from '@dsa/shared';

import { api, type CodingHoursPace } from '@/lib/api';
import { Button, Card, CardHeader } from '@/components/ui';
import { PACE_STATUS_STYLES, PACE_STYLES, titleCase } from '@/lib/pace-ui';
import { timeAgo } from '@/lib/utils';

/** Flags shown before "older flags" is mentioned: enough for the current pattern and its recent history. */
const SHOWN = 10;

const fmtWhen = (iso: string): string =>
  new Date(iso).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  });

export function PaceReviewPanel({ studentId }: { studentId: string }) {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });
  const allowed = me.data?.role === 'ADMIN' || me.data?.role === 'MENTOR';
  const flags = useQuery({
    queryKey: ['pace-flags', 'student', studentId],
    queryFn: () => api.paceFlagsForStudent(studentId),
    enabled: allowed,
    retry: false,
  });
  const list = flags.data?.flags ?? [];

  // A link from Campus Analysis lands on #pace; the section only exists once the flags have loaded.
  useEffect(() => {
    if (list.length > 0 && typeof window !== 'undefined' && window.location.hash === '#pace') {
      document.getElementById('pace')?.scrollIntoView({ block: 'start' });
    }
  }, [list.length]);

  if (!allowed || flags.isError || list.length === 0) return null;

  return (
    <Card id="pace">
      <CardHeader
        title="Pace review"
        description={PACE_DEFINITION}
      />
      <div className="divide-y divide-[var(--color-border)]">
        {list.slice(0, SHOWN).map((flag) => (
          <FlagCard key={flag.id} flag={flag} studentId={studentId} />
        ))}
      </div>
      {list.length > SHOWN ? (
        <p className="border-t border-[var(--color-border)] px-5 py-3 text-xs text-[var(--color-fg-muted)]">
          {list.length - SHOWN} older flag{list.length - SHOWN === 1 ? '' : 's'} not shown.
        </p>
      ) : null}
    </Card>
  );
}

function FlagCard({ flag, studentId }: { flag: CodingHoursPace; studentId: string }) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState(flag.reviewNote ?? '');
  const [message, setMessage] = useState<string | null>(null);

  // The note on the server can change under this card (a decision on a neighbouring flag spreads to
  // it). Follow it, or a later click from this card would silently replace that note with a blank.
  useEffect(() => {
    setNote(flag.reviewNote ?? '');
  }, [flag.reviewNote, flag.status]);

  const decide = useMutation({
    mutationFn: (status: CodingHoursPace['status']) => api.reviewPaceFlag(flag.id, { status, note: note.trim() || undefined }),
    onSuccess: async (res, status) => {
      setMessage(
        status === 'OPEN'
          ? 'Reopened.'
          : `Marked ${PACE_STATUS_LABEL[status].toLowerCase()}.` +
              (res.alsoApplied > 0
                ? ` Also applied to ${res.alsoApplied} other open flag${res.alsoApplied === 1 ? '' : 's'} from the same stretch of activity.`
                : ''),
      );
      if (status === 'OPEN') setNote('');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['pace-flags', 'student', studentId] }),
        queryClient.invalidateQueries({ queryKey: ['coding-hours-overview'] }),
      ]);
    },
    onError: () => setMessage(null),
  });

  const dismissed = flag.status === 'FALSE_POSITIVE';
  const tier = PACE_STYLES[flag.tier];
  const decided = flag.status !== 'OPEN';

  return (
    <div className={`space-y-3 px-5 py-4 ${dismissed ? 'opacity-70' : ''}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${tier.bg} ${tier.text}`}>{PACE_TIER_LABEL[flag.tier]}</span>
        <span className="text-sm font-medium">Flagged for {flag.dayKey}</span>
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${PACE_STATUS_STYLES[flag.status]}`}>
          {PACE_STATUS_LABEL[flag.status]}
        </span>
        <span className="text-xs text-[var(--color-fg-muted)]">
          {flag.fastFirstTry} of {flag.firstTryAccepts} first-try accepts fast ({flag.fastSharePct}%) · burst of {flag.burstSize}
          {flag.clusterCount > 0 ? ` · same problem as classmates ${flag.clusterCount}\u00d7` : ''}
        </span>
      </div>

      <ul className="list-disc space-y-1 pl-5 text-xs text-[var(--color-fg-muted)]">
        {flag.reasons.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>

      {flag.examples.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-[var(--color-fg-muted)]">
                <th className="py-1 pr-4 font-medium">Fastest accepts</th>
                <th className="py-1 pr-4 font-medium">Difficulty</th>
                <th className="py-1 pr-4 font-medium">After previous submission</th>
                <th className="py-1 pr-4 font-medium">Problem set</th>
                <th className="py-1 font-medium">When (IST)</th>
              </tr>
            </thead>
            <tbody>
              {flag.examples.map((e) => (
                <tr key={`${e.titleSlug}-${e.at}`} className="border-t border-[var(--color-border)]">
                  <td className="py-1.5 pr-4">
                    <a
                      href={`https://leetcode.com/problems/${e.titleSlug}/`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[var(--color-brand)] underline-offset-2 hover:underline"
                    >
                      {e.titleSlug}
                    </a>
                  </td>
                  <td className="py-1.5 pr-4">{titleCase(e.difficulty)}</td>
                  <td className="py-1.5 pr-4 tabular-nums">{e.gapSeconds}s</td>
                  <td className="py-1.5 pr-4">{e.assigned ? 'Assigned' : 'Not assigned'}</td>
                  <td className="py-1.5 tabular-nums">{fmtWhen(e.at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <div className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface-sunken)] p-3">
        {decided ? (
          <p className="mb-2 text-xs text-[var(--color-fg-muted)]">
            <span className="font-medium text-[var(--color-fg)]">{PACE_STATUS_LABEL[flag.status]}</span>
            {flag.reviewedByName ? ` by ${flag.reviewedByName}` : ''}
            {flag.reviewedAt ? ` · ${timeAgo(flag.reviewedAt)}` : ''}.{' '}
            {PACE_STATUS_HELP[flag.status]}
            {flag.reviewNote ? <span className="mt-1 block italic">&ldquo;{flag.reviewNote}&rdquo;</span> : null}
          </p>
        ) : (
          <p className="mb-2 text-xs text-[var(--color-fg-muted)]">
            This is a prompt to look, not proof. After looking, record what you found. It also covers this student&apos;s other open
            flags from the same stretch of activity, and carries to tomorrow&apos;s flag.
          </p>
        )}
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={PACE_REVIEW_NOTE_MAX}
          rows={2}
          placeholder="Optional note (what you saw, who you spoke to)"
          aria-label="Note"
          className="w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] px-2.5 py-1.5 text-xs"
        />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {PACE_REVIEW_DECISIONS.map((status) => (
            <Button
              key={status}
              variant={flag.status === status ? 'primary' : 'secondary'}
              className="px-3 py-1.5 text-xs"
              title={PACE_STATUS_HELP[status]}
              loading={decide.isPending && decide.variables === status}
              disabled={decide.isPending}
              onClick={() => decide.mutate(status)}
            >
              {PACE_STATUS_LABEL[status]}
            </Button>
          ))}
          {decided ? (
            <Button
              variant="ghost"
              className="px-3 py-1.5 text-xs"
              title="Put it back to not reviewed"
              disabled={decide.isPending}
              onClick={() => decide.mutate('OPEN')}
            >
              Reopen
            </Button>
          ) : null}
          <span className="text-[11px] text-[var(--color-fg-muted)]">{note.length}/{PACE_REVIEW_NOTE_MAX}</span>
        </div>
        {message ? <p className="mt-2 text-xs text-green-700">{message}</p> : null}
        {decide.isError ? (
          <p className="mt-2 text-xs text-red-600">
            Could not save that: {decide.error instanceof Error ? decide.error.message : 'please try again'}.
          </p>
        ) : null}
      </div>
    </div>
  );
}
