/**
 * "Total" and "Others" — how much a student solves on LeetCode beyond what Coding Hours gave them.
 *
 * Shown as two extra columns ("Total" and "Others") next to the weekly figures on Campus
 * Analysis. It answers one question for a mentor: is this student practising on their own, even when they are not
 * doing the assigned set? It is **informational only**: it never feeds a performance band, a
 * solve or attempt rate, a score or a leaderboard.
 *
 * Definitions
 *
 *  * **Window**: the Monday-to-Sunday calendar week containing the selected end date, counted
 *    up to (and including) that end date. "This week, till that date".
 *  * **Total**: the number of *different* problems the student had an accepted
 *    submission for inside the window. Different problems, not accepted submissions: solving
 *    one problem six times is one problem, so re-submitting cannot inflate the figure.
 *  * **Assigned set**: every problem the student was given on any day of that same
 *    Monday-to-Sunday week, including days after the end date (solving tomorrow's set early
 *    is still working on assigned problems, not "own practice").
 *  * **Others** (`ownPractice` in code): solved problems that are not in the assigned set.
 *    Total - Others = assigned problems solved.
 *
 * Limits, which the UI states next to the figure
 *
 *  * It is a **minimum**. LeetCode only exposes a student's latest 20 submissions per read, so
 *    a student who submits more than that between two syncs has older ones the tool never saw.
 *  * It counts activity, not learning: it cannot tell a new problem from re-solving an old one.
 *  * It is as fresh as the last sync.
 *
 * Pure: no I/O, no clock reads.
 */

import type { DayKey } from './time';

export interface PracticeWindow {
  /** Monday of the week containing the end date. */
  weekStart: DayKey;
  /** Sunday of that week. The assigned set is read across the whole week. */
  weekEnd: DayKey;
  /** The window's first day (`weekStart`). */
  from: DayKey;
  /** The window's last day: the selected end date. */
  to: DayKey;
}

export interface PracticeSubmission {
  studentId: string;
  titleSlug: string;
  /** Only `ACCEPTED` counts; anything else is ignored. */
  status: string;
  dayKey: DayKey;
}

export interface PracticeAssigned {
  studentId: string;
  titleSlug: string;
}

export interface StudentPractice {
  /** Different problems with an accepted submission in the window. */
  solvedAll: number;
  /** Of those, how many were in the student's assigned set that week. */
  solvedAssigned: number;
  /** Of those, how many were not: the student's own practice. */
  ownPractice: number;
}

const DAY_MS = 86_400_000;

function parseDay(dayKey: DayKey): number {
  return Date.parse(`${dayKey}T00:00:00Z`);
}

function formatDay(ms: number): DayKey {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * The Monday-to-Sunday week containing `asOf`, counted up to `asOf`.
 *
 * Calendar dates only, in UTC arithmetic on the day key: a day key is already an IST calendar
 * date, so no timezone conversion happens here.
 */
export function practiceWindow(asOf: DayKey): PracticeWindow {
  const ms = parseDay(asOf);
  if (Number.isNaN(ms)) throw new Error(`Invalid day key: ${asOf}`);
  const dow = new Date(ms).getUTCDay(); // 0 = Sunday ... 6 = Saturday
  const sinceMonday = (dow + 6) % 7;
  const monday = ms - sinceMonday * DAY_MS;
  const weekStart = formatDay(monday);
  return { weekStart, weekEnd: formatDay(monday + 6 * DAY_MS), from: weekStart, to: asOf };
}

/**
 * One result per requested student, including students with no activity (all zeros), so the
 * caller never has to distinguish "missing" from "zero".
 */
export function summarisePractice(input: {
  studentIds: readonly string[];
  window: PracticeWindow;
  submissions: readonly PracticeSubmission[];
  assigned: readonly PracticeAssigned[];
}): Map<string, StudentPractice> {
  const { window } = input;

  const assignedBy = new Map<string, Set<string>>();
  for (const row of input.assigned) {
    let set = assignedBy.get(row.studentId);
    if (!set) assignedBy.set(row.studentId, (set = new Set()));
    set.add(row.titleSlug);
  }

  const solvedBy = new Map<string, Set<string>>();
  for (const row of input.submissions) {
    if (row.status !== 'ACCEPTED') continue;
    if (row.dayKey < window.from || row.dayKey > window.to) continue;
    let set = solvedBy.get(row.studentId);
    if (!set) solvedBy.set(row.studentId, (set = new Set()));
    set.add(row.titleSlug);
  }

  const result = new Map<string, StudentPractice>();
  for (const studentId of input.studentIds) {
    const solved = solvedBy.get(studentId) ?? new Set<string>();
    const assigned = assignedBy.get(studentId) ?? new Set<string>();
    let solvedAssigned = 0;
    for (const slug of solved) if (assigned.has(slug)) solvedAssigned += 1;
    result.set(studentId, {
      solvedAll: solved.size,
      solvedAssigned,
      ownPractice: solved.size - solvedAssigned,
    });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Wording shown to people reading the table
// ---------------------------------------------------------------------------

export interface PracticeColumnDefinition {
  /** The column heading, exactly as it appears in the table. */
  term: string;
  /** One short bold sentence (no trailing full stop; the UI adds it). */
  rule: string;
  description: string;
}

/**
 * What each Practice column means, in plain language. One source for the legend box, the
 * column tooltips and the tests, so they cannot disagree.
 */
export const PRACTICE_COLUMN_DEFINITIONS: readonly PracticeColumnDefinition[] = [
  {
    term: 'Total',
    rule: 'Different problems solved this week, up to the End Date',
    description:
      'Every different LeetCode problem the student has an accepted solution for, from Monday up to ' +
      'the End Date (today, if the End Date is today). It includes assigned and non-assigned problems, ' +
      'and a problem solved several times counts once. It is not the same as the "Solved" column, which ' +
      'counts only assigned questions over the selected dates.',
  },
  {
    term: 'Others',
    rule: 'Solved problems that were not assigned',
    description:
      'Problems the student solved outside the questions Coding Hours gave them that week, so their ' +
      'self-started practice. Assigned problems, even if solved early or late, are not counted here. ' +
      'Total \u2212 Others = assigned problems solved.',
  },
  {
    term: '\u2014',
    rule: 'LeetCode data could not be read',
    description:
      'The profile is private, missing or unreadable, so the figure is unknown. It does not mean zero.',
  },
];

/** Cautions shown under the definitions. */
export const PRACTICE_COLUMN_NOTES: readonly string[] = [
  "Window: Monday of the End Date's week, up to the End Date.",
  "A minimum: LeetCode only exposes a student's latest 20 submissions per sync, so students who " +
    'submit a lot can be undercounted.',
  'Activity, not learning: these columns never affect bands, rates, scores or the leaderboard.',
];
