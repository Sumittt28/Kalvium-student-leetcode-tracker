'use client';

/**
 * Submission timeline, on a student's page: one day's submissions in the order they were made, with
 * the time since the previous one.
 *
 * Just the data. It does not mark anything fast or slow, colour a gap, or draw a conclusion: what the
 * gaps mean is for the person reading them. Mentors and admins only; it renders nothing for anyone else.
 */

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatGap } from '@dsa/shared';

import { api } from '@/lib/api';
import { Card, CardHeader } from '@/components/ui';
import { timeAgo } from '@/lib/utils';

/** The program runs in India Standard Time; every time on this screen is shown in it. */
const clock = (iso: string): string =>
  new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });

const fmtDay = (day: string): string =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' });

const titleCase = (s: string): string => s.charAt(0) + s.slice(1).toLowerCase();

export function SubmissionTimelinePanel({ studentId }: { studentId: string }) {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });
  const allowed = me.data?.role === 'ADMIN' || me.data?.role === 'MENTOR';

  // `?day=YYYY-MM-DD` on the page address opens that day (links from Campus Analysis use it).
  const [day, setDay] = useState<string | undefined>(undefined);
  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('day');
    if (fromUrl && /^\d{4}-\d{2}-\d{2}$/.test(fromUrl)) setDay(fromUrl);
  }, []);

  const timeline = useQuery({
    queryKey: ['submission-timeline', studentId, day ?? 'latest'],
    queryFn: () => api.submissionTimeline(studentId, day),
    enabled: allowed,
    retry: false,
  });
  const data = timeline.data;

  // A link from Campus Analysis lands on #timeline; the section is only there once the data has loaded.
  useEffect(() => {
    if (data && window.location.hash === '#timeline') document.getElementById('timeline')?.scrollIntoView({ block: 'start' });
  }, [data]);

  if (!allowed || timeline.isError) return null;

  return (
    <Card id="timeline">
      <CardHeader
        title="Submission timeline"
        description="Every submission on one day, in the order it was made, with the time since the previous one. Times are IST."
      />
      <div className="space-y-4 px-5 py-4">
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs font-medium" htmlFor="timeline-day">Day</label>
          <input
            id="timeline-day"
            type="date"
            value={data?.day ?? day ?? ''}
            onChange={(e) => e.target.value && setDay(e.target.value)}
            className="rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] px-2 py-1 text-xs"
          />
          {(data?.recentDays ?? []).slice(0, 10).map((d) => (
            <button
              key={d.day}
              onClick={() => setDay(d.day)}
              title={`${d.submissions} submission${d.submissions === 1 ? '' : 's'}, ${d.accepted} accepted`}
              className={`rounded-full border px-2.5 py-0.5 text-xs ${
                d.day === data?.day
                  ? 'border-[var(--color-brand)] bg-[var(--color-brand-soft)] text-[var(--color-brand)]'
                  : 'border-[var(--color-border-strong)] text-[var(--color-fg-muted)] hover:bg-[var(--color-surface-sunken)]'
              }`}
            >
              {fmtDay(d.day)} <span className="tabular-nums">· {d.submissions}</span>
            </button>
          ))}
        </div>

        {timeline.isLoading || !data ? (
          <p className="text-xs text-[var(--color-fg-muted)]">Loading…</p>
        ) : data.rows.length === 0 ? (
          <p className="text-sm text-[var(--color-fg-muted)]">No submissions recorded for {data.day}.</p>
        ) : (
          <>
            <p className="text-xs text-[var(--color-fg-muted)]">
              {data.summary.submissions} submission{data.summary.submissions === 1 ? '' : 's'} on {data.day}, {data.summary.accepted} accepted.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-[var(--color-fg-muted)]">
                    <th className="py-1.5 pr-3 font-medium">#</th>
                    <th className="py-1.5 pr-4 font-medium">Time</th>
                    <th className="py-1.5 pr-4 font-medium">Problem</th>
                    <th className="py-1.5 pr-4 font-medium">Difficulty</th>
                    <th className="py-1.5 pr-4 font-medium">Set</th>
                    <th className="py-1.5 pr-4 font-medium">Result</th>
                    <th className="py-1.5 pr-4 text-right font-medium" title="Time since the previous submission of any kind, including a failed attempt">
                      Since previous submission
                    </th>
                    <th className="py-1.5 text-right font-medium" title="For an accepted submission: time since the previous accepted one">
                      Since previous accepted
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((r) => (
                    <tr key={`${r.n}-${r.at}`} className="border-t border-[var(--color-border)]">
                      <td className="py-1.5 pr-3 tabular-nums text-[var(--color-fg-muted)]">{r.n}</td>
                      <td className="py-1.5 pr-4 tabular-nums">{clock(r.at)}</td>
                      <td className="py-1.5 pr-4">
                        <a href={r.url} target="_blank" rel="noreferrer" className="text-[var(--color-brand)] underline-offset-2 hover:underline">
                          {r.title}
                        </a>
                      </td>
                      <td className="py-1.5 pr-4">{r.difficulty ? titleCase(r.difficulty) : <span title="LeetCode difficulty not known yet">Unknown</span>}</td>
                      <td className="py-1.5 pr-4">{r.assigned ? 'Assigned' : 'Own practice'}</td>
                      <td className="py-1.5 pr-4">{r.accepted ? 'Accepted' : 'Not accepted'}</td>
                      <td className="py-1.5 pr-4 text-right tabular-nums">{formatGap(r.gapSeconds)}</td>
                      <td className="py-1.5 text-right tabular-nums">{formatGap(r.gapFromAcceptedSeconds)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {data ? (
          <p className="text-[11px] text-[var(--color-fg-muted)]">
            As fresh as the last sync{data.lastSyncedAt ? ` (${timeAgo(data.lastSyncedAt)})` : ' (this student has not been synced yet)'}.
            LeetCode only shows a student&apos;s latest 20 submissions per read, so a very busy stretch between two syncs can be missing some.
            &ldquo;Own practice&rdquo; means the problem is not in a Coding Hours set given to this student&apos;s campus.
          </p>
        ) : null}
      </div>
    </Card>
  );
}
