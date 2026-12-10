/**
 * Submission timeline: one student, one day, their submissions in order with the time between each.
 *
 * Plain data. Nothing here classifies, flags or scores, and nothing feeds a score, band or flag:
 * it reads the submission mirror and reports it. The ordering and the gaps are the pure
 * `buildTimeline` in `@dsa/shared`.
 *
 * Limits, which the screen states beside the data:
 *  * It is as fresh as the last sync, and LeetCode exposes a student's latest 20 submissions per
 *    read, so a very busy stretch between two syncs can have submissions the tool never saw.
 *  * Difficulty comes from LeetCode and is shown as unknown rather than guessed.
 */

import { Injectable, NotFoundException } from '@nestjs/common';
import { addDays, buildTimeline, type DayKey, type PaceDifficulty } from '@dsa/shared';

import { ProgramTimeService } from '../../common/services/program-time.service';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { PaceService } from '../pace/pace.service';

/** Days offered as quick links, and how far back they reach. */
const RECENT_DAYS_BACK = 45;
/** Difficulties fetched from LeetCode per request for problems nobody has looked up yet. */
const MAX_LOOKUPS = 40;

export interface TimelineRowView {
  n: number;
  /** ISO instant; the screen shows it in program time. */
  at: string;
  titleSlug: string;
  title: string;
  url: string;
  accepted: boolean;
  language: string | null;
  difficulty: PaceDifficulty | null;
  assigned: boolean;
  gapSeconds: number | null;
  gapFromAcceptedSeconds: number | null;
}

export interface SubmissionTimelineView {
  student: { id: string; name: string };
  day: DayKey;
  /** When the tool last read this student's LeetCode, so the screen can say how fresh this is. */
  lastSyncedAt: string | null;
  summary: { submissions: number; accepted: number };
  rows: TimelineRowView[];
  /** Recent days that have any submissions, newest first, as quick links. */
  recentDays: { day: DayKey; submissions: number; accepted: number }[];
}

@Injectable()
export class SubmissionTimelineService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly time: ProgramTimeService,
    private readonly pace: PaceService,
  ) {}

  async forStudentDay(studentId: string, day?: DayKey): Promise<SubmissionTimelineView> {
    const student = await this.prisma.student.findUnique({
      where: { id: studentId },
      select: { id: true, name: true, campusId: true, syncState: { select: { lastSyncedAt: true } } },
    });
    if (!student) throw new NotFoundException(`Student ${studentId} was not found`);

    const since = addDays(this.time.today(), -RECENT_DAYS_BACK);
    const counts = await this.prisma.submission.groupBy({
      by: ['dayKey', 'status'],
      where: { studentId, dayKey: { gte: since } },
      _count: { _all: true },
    });
    const byDay = new Map<DayKey, { submissions: number; accepted: number }>();
    for (const c of counts) {
      const d = byDay.get(c.dayKey) ?? { submissions: 0, accepted: 0 };
      d.submissions += c._count._all;
      if (c.status === 'ACCEPTED') d.accepted += c._count._all;
      byDay.set(c.dayKey, d);
    }
    const recentDays = [...byDay.entries()]
      .map(([d, v]) => ({ day: d, ...v }))
      .sort((a, b) => b.day.localeCompare(a.day));

    // No day asked for: the most recent day this student has submissions on, else today.
    let chosen = day;
    if (!chosen) {
      const latest = await this.prisma.submission.findFirst({
        where: { studentId },
        orderBy: { dayKey: 'desc' },
        select: { dayKey: true },
      });
      chosen = latest?.dayKey ?? this.time.today();
    }

    const stored = await this.prisma.submission.findMany({
      where: { studentId, dayKey: chosen },
      select: { id: true, titleSlug: true, title: true, status: true, language: true, submittedAt: true },
    });

    const slugs = [...new Set(stored.map((s) => s.titleSlug))];
    const { difficulty } = await this.pace.difficultiesFor(slugs, MAX_LOOKUPS);
    const assignedByCampus = await this.pace.assignedSlugsByCampus();
    const campusSet = student.campusId ? assignedByCampus.get(student.campusId) : undefined;
    const everyoneSet = assignedByCampus.get(null);

    const rows = buildTimeline(
      stored.map((s) => ({
        id: s.id,
        at: Math.floor(s.submittedAt.getTime() / 1000),
        titleSlug: s.titleSlug,
        title: s.title,
        accepted: s.status === 'ACCEPTED',
        language: s.language,
        difficulty: difficulty.get(s.titleSlug) ?? null,
        assigned: Boolean(campusSet?.has(s.titleSlug) || everyoneSet?.has(s.titleSlug)),
      })),
    );

    return {
      student: { id: student.id, name: student.name },
      day: chosen,
      lastSyncedAt: student.syncState?.lastSyncedAt ? student.syncState.lastSyncedAt.toISOString() : null,
      summary: { submissions: rows.length, accepted: rows.filter((r) => r.accepted).length },
      rows: rows.map((r) => ({
        n: r.n,
        at: new Date(r.at * 1000).toISOString(),
        titleSlug: r.titleSlug,
        title: r.title,
        url: `https://leetcode.com/problems/${r.titleSlug}/`,
        accepted: r.accepted,
        language: r.language,
        difficulty: r.difficulty,
        assigned: r.assigned,
        gapSeconds: r.gapSeconds,
        gapFromAcceptedSeconds: r.gapFromAcceptedSeconds,
      })),
      recentDays,
    };
  }
}
