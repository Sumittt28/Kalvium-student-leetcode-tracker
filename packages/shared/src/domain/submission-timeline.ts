/**
 * Submission timeline: for one student on one day, their submissions in the order they were made,
 * with the time between each one and the one before.
 *
 * Plain data. It judges nothing: no "fast", no "slow", no threshold, no flag, no score. What the
 * gaps mean is for the person reading them to decide.
 *
 * Two gaps are given for each row, because "the one before" can mean two things:
 *  * `gapSeconds`: since the previous submission of any kind (a failed attempt counts), i.e. how long
 *    since the student last pressed Submit.
 *  * `gapFromAcceptedSeconds`: for an accepted row only, since the previous *accepted* one, i.e. the
 *    time between Q1 solved and Q2 solved, however many failed attempts came in between.
 *
 * Pure and dependency-free, like the rest of this package.
 */

import type { PaceDifficulty } from './pace';

/** One submission as the timeline needs it. `at` is epoch seconds. */
export interface TimelineSubmission {
  id: string;
  at: number;
  titleSlug: string;
  title: string;
  accepted: boolean;
  language: string | null;
  /** `null` when LeetCode's difficulty for the problem is not known: shown as unknown, never guessed. */
  difficulty: PaceDifficulty | null;
  /** In a Coding Hours set given to the student's campus. */
  assigned: boolean;
}

export interface TimelineRow extends TimelineSubmission {
  /** 1-based position in the day. */
  n: number;
  /** Seconds since the previous submission of any kind; `null` for the first of the day. */
  gapSeconds: number | null;
  /** Accepted rows only: seconds since the previous accepted one; `null` for the first accepted, and for a non-accepted row. */
  gapFromAcceptedSeconds: number | null;
}

/**
 * Order the submissions by time and work out the gaps. Submissions in the same second keep a stable
 * order (by id) so the same data always reads the same way.
 */
export function buildTimeline(submissions: readonly TimelineSubmission[]): TimelineRow[] {
  const sorted = [...submissions].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  let previous: TimelineSubmission | null = null;
  let previousAccepted: TimelineSubmission | null = null;
  return sorted.map((s, index) => {
    const row: TimelineRow = {
      ...s,
      n: index + 1,
      gapSeconds: previous ? s.at - previous.at : null,
      gapFromAcceptedSeconds: s.accepted && previousAccepted ? s.at - previousAccepted.at : null,
    };
    previous = s;
    if (s.accepted) previousAccepted = s;
    return row;
  });
}

/**
 * A gap as people read it: `45s`, `1m 05s`, `1h 02m`. `null` is a dash, and 0 is `0s` (the same
 * second), not a dash, because "no gap" and "no previous submission" are different facts.
 */
export function formatGap(seconds: number | null): string {
  if (seconds === null) return '\u2014';
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}
