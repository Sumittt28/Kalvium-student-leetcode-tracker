import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  DEFAULT_QUESTION_EMAIL_CONFIG,
  buildQuestionEmails,
  cleanPeople,
  type EmailPerson,
  type QuestionEmailConfig,
  type QuestionEmailDraft,
} from '@dsa/shared';

import type { RequestUser } from '../../common/decorators';
import { PrismaService } from '../../infra/prisma/prisma.service';

const CONFIG_KEY = 'questionEmails.config';
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const GROUP_KEY = /^(cluster-\d{1,3}|campus-[A-Za-z0-9_-]{1,40})$/;
const BATCH_KEY = /^[A-Za-z0-9_-]{1,24}$/;

export type MarkAction = 'DRAFT_CREATED' | 'SENT' | 'CLEAR_DRAFT' | 'CLEAR_SENT';

export interface QuestionEmailStatus {
  draftCreatedAt: string | null;
  draftCreatedBy: string | null;
  sentMarkedAt: string | null;
  sentMarkedBy: string | null;
}

export interface QuestionEmailItem extends QuestionEmailDraft {
  status: QuestionEmailStatus;
}

export interface QuestionEmailGroup {
  groupKey: string;
  label: string;
  campuses: { code: string; name: string }[];
  emails: QuestionEmailItem[];
  /** Why there is nothing to send here (a Sunday, or no assignments yet), when that is the case. */
  note: string | null;
}

const isSunday = (dayKey: string): boolean => new Date(`${dayKey}T00:00:00Z`).getUTCDay() === 0;

function assertDayKey(dayKey: string): void {
  if (!DAY_KEY.test(dayKey) || Number.isNaN(Date.parse(`${dayKey}T00:00:00Z`))) {
    throw new BadRequestException('dayKey must be a real date in YYYY-MM-DD format.');
  }
}

/**
 * Question Emails: the day's questions as ready-to-send emails, built from the day's assignments.
 *
 * Nothing here sends anything. It reads what the tool assigned, works out which emails should exist
 * and who they are for (see `buildQuestionEmails`), and remembers who created a draft or marked an
 * email sent. The emails are never stored, so they cannot drift from the assignments.
 */
@Injectable()
export class QuestionEmailsService {
  constructor(private readonly prisma: PrismaService) {}

  // ---- settings ------------------------------------------------------------

  async getConfig(): Promise<QuestionEmailConfig> {
    const row = await this.prisma.setting.findUnique({ where: { key: CONFIG_KEY } });
    const raw = (row?.value ?? {}) as Partial<QuestionEmailConfig>;
    const asPeople = (value: unknown): EmailPerson[] =>
      Array.isArray(value)
        ? value
            .filter((p): p is EmailPerson => !!p && typeof (p as EmailPerson).email === 'string')
            .map((p) => ({ name: String(p.name ?? ''), email: String(p.email) }))
        : [];
    return {
      toAlways: asPeople(raw.toAlways),
      cc: asPeople(raw.cc),
      subjectTemplate:
        typeof raw.subjectTemplate === 'string' && raw.subjectTemplate.trim()
          ? raw.subjectTemplate
          : DEFAULT_QUESTION_EMAIL_CONFIG.subjectTemplate,
      defaultSignOffTitle:
        typeof raw.defaultSignOffTitle === 'string' && raw.defaultSignOffTitle.trim()
          ? raw.defaultSignOffTitle
          : DEFAULT_QUESTION_EMAIL_CONFIG.defaultSignOffTitle,
      // Safe by default: anything other than an explicit `false` keeps test mode on.
      testMode: raw.testMode === false ? false : true,
    };
  }

  async saveConfig(input: Partial<QuestionEmailConfig>): Promise<QuestionEmailConfig> {
    const current = await this.getConfig();
    const next: QuestionEmailConfig = { ...current };

    const people = (label: string, value: unknown): EmailPerson[] => {
      if (!Array.isArray(value)) throw new BadRequestException(`${label} must be a list.`);
      const cleaned = cleanPeople(value as EmailPerson[]);
      if (cleaned.invalid.length > 0) {
        throw new BadRequestException(`${label} has invalid email address(es): ${cleaned.invalid.map((p) => p.email).join(', ')}.`);
      }
      return cleaned.people;
    };
    if (input.toAlways !== undefined) next.toAlways = people('The always-To list', input.toAlways);
    if (input.cc !== undefined) next.cc = people('The Cc list', input.cc);
    if (input.subjectTemplate !== undefined) {
      const t = String(input.subjectTemplate).trim();
      if (!t || t.length > 300) throw new BadRequestException('The subject must be 1-300 characters.');
      if (!t.includes('{batch}')) throw new BadRequestException('The subject must include {batch}, so each batch\'s email is told apart.');
      next.subjectTemplate = t;
    }
    if (input.defaultSignOffTitle !== undefined) {
      const t = String(input.defaultSignOffTitle).trim();
      if (!t || t.length > 120) throw new BadRequestException('The default sign-off line must be 1-120 characters.');
      next.defaultSignOffTitle = t;
    }

    if (input.testMode !== undefined) {
      if (typeof input.testMode !== 'boolean') throw new BadRequestException('Test mode must be on or off.');
      next.testMode = input.testMode;
    }

    await this.prisma.setting.upsert({
      where: { key: CONFIG_KEY },
      create: { key: CONFIG_KEY, value: next as never },
      update: { value: next as never },
    });
    return next;
  }

  // ---- the day -------------------------------------------------------------

  async day(user: RequestUser, dayKey: string) {
    assertDayKey(dayKey);
    const config = await this.getConfig();

    // Every campus in Coding Hours, so a cluster with nothing today still appears (with the reason).
    const campuses = await this.prisma.campus.findMany({
      where: { codingHoursEnabled: true, status: 'ACTIVE' },
      select: { id: true, code: true, name: true, cluster: true, sortOrder: true },
      orderBy: [{ cluster: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }],
    });
    const campusIds = campuses.map((c) => c.id);

    const assignments = await this.prisma.assignment.findMany({
      where: { dayKey, campusId: { in: campusIds } },
      select: {
        id: true,
        campusId: true,
        batchId: true,
        batch: { select: { code: true } },
        problems: {
          orderBy: { position: 'asc' },
          select: { position: true, problem: { select: { title: true, titleSlug: true, difficulty: true } } },
        },
      },
    });
    const campusById = new Map(campuses.map((c) => [c.id, c]));

    const students = await this.prisma.student.findMany({
      where: { status: 'ACTIVE', campusId: { in: campusIds } },
      select: { campusId: true, batchId: true, name: true, email: true },
    });

    const mentorRows = await this.prisma.mentorCampus.findMany({
      where: { campusId: { in: campusIds }, user: { isActive: true, role: 'MENTOR' } },
      select: { campusId: true, user: { select: { name: true, email: true } } },
    });

    const drafts = buildQuestionEmails({
      dayKey,
      assignments: assignments.map((a) => {
        const campus = campusById.get(a.campusId as string)!;
        return {
          assignmentId: a.id,
          campusId: campus.id,
          campusCode: campus.code,
          campusName: campus.name,
          cluster: campus.cluster,
          batchId: a.batchId,
          batchCode: a.batch?.code ?? null,
          problems: a.problems.map((p) => ({
            position: p.position,
            title: p.problem.title,
            titleSlug: p.problem.titleSlug,
            difficulty: String(p.problem.difficulty),
          })),
        };
      }),
      students: students
        .filter((s): s is typeof s & { campusId: string } => s.campusId !== null)
        .map((s) => ({ campusId: s.campusId, batchId: s.batchId, name: s.name, email: s.email })),
      mentors: mentorRows.map((m) => ({ campusId: m.campusId, name: m.user.name, email: m.user.email })),
      config,
    });

    const logs = await this.prisma.questionEmailLog.findMany({ where: { dayKey } });
    const statusOf = (groupKey: string, batchKey: string): QuestionEmailStatus => {
      const log = logs.find((l) => l.groupKey === groupKey && l.batchKey === batchKey);
      return {
        draftCreatedAt: log?.draftCreatedAt?.toISOString() ?? null,
        draftCreatedBy: log?.draftCreatedByName ?? null,
        sentMarkedAt: log?.sentMarkedAt?.toISOString() ?? null,
        sentMarkedBy: log?.sentMarkedByName ?? null,
      };
    };

    // One group per cluster, and one per campus that is in no cluster.
    const groups = new Map<string, QuestionEmailGroup>();
    for (const c of campuses) {
      const groupKey = c.cluster !== null ? `cluster-${c.cluster}` : `campus-${c.code}`;
      const label = c.cluster !== null ? `Cluster ${c.cluster}` : c.name;
      const g = groups.get(groupKey) ?? { groupKey, label, campuses: [], emails: [], note: null };
      g.campuses.push({ code: c.code, name: c.name });
      groups.set(groupKey, g);
    }
    for (const d of drafts) {
      groups.get(d.groupKey)?.emails.push({ ...d, status: statusOf(d.groupKey, d.batchKey) });
    }
    const sunday = isSunday(dayKey);
    for (const g of groups.values()) {
      if (g.emails.length === 0) {
        g.note = sunday
          ? 'Sunday: no questions are assigned on Sundays.'
          : 'No questions are assigned for this day (yet), so there is nothing to email.';
      }
    }

    const me = await this.prisma.user.findUnique({ where: { id: user.id }, select: { name: true, emailSignOffTitle: true } });
    return {
      dayKey,
      isSunday: sunday,
      /** While true, the page fills Gmail messages for the person clicking only. */
      testMode: config.testMode,
      sender: {
        name: me?.name ?? user.name,
        title: me?.emailSignOffTitle?.trim() || config.defaultSignOffTitle,
        customTitle: me?.emailSignOffTitle ?? null,
      },
      groups: [...groups.values()],
    };
  }

  // ---- tracking ------------------------------------------------------------

  async mark(user: RequestUser, input: { dayKey: string; groupKey: string; batchKey: string; action: MarkAction }) {
    assertDayKey(input.dayKey);
    if (!GROUP_KEY.test(input.groupKey)) throw new BadRequestException('Unknown email group.');
    if (!BATCH_KEY.test(input.batchKey)) throw new BadRequestException('Unknown batch.');
    const now = new Date();
    const who = { id: user.id, name: user.name };

    const patch: Record<string, unknown> = {};
    switch (input.action) {
      case 'DRAFT_CREATED':
        Object.assign(patch, { draftCreatedAt: now, draftCreatedById: who.id, draftCreatedByName: who.name });
        break;
      case 'SENT':
        Object.assign(patch, { sentMarkedAt: now, sentMarkedById: who.id, sentMarkedByName: who.name });
        break;
      case 'CLEAR_DRAFT':
        Object.assign(patch, { draftCreatedAt: null, draftCreatedById: null, draftCreatedByName: null });
        break;
      case 'CLEAR_SENT':
        Object.assign(patch, { sentMarkedAt: null, sentMarkedById: null, sentMarkedByName: null });
        break;
      default:
        throw new BadRequestException('Unknown action.');
    }

    const log = await this.prisma.questionEmailLog.upsert({
      where: { dayKey_groupKey_batchKey: { dayKey: input.dayKey, groupKey: input.groupKey, batchKey: input.batchKey } },
      create: { dayKey: input.dayKey, groupKey: input.groupKey, batchKey: input.batchKey, ...patch },
      update: patch,
    });
    return {
      draftCreatedAt: log.draftCreatedAt?.toISOString() ?? null,
      draftCreatedBy: log.draftCreatedByName,
      sentMarkedAt: log.sentMarkedAt?.toISOString() ?? null,
      sentMarkedBy: log.sentMarkedByName,
    } satisfies QuestionEmailStatus;
  }

  // ---- who may send --------------------------------------------------------

  listSenders() {
    return this.prisma.user.findMany({
      where: { role: { in: ['ADMIN', 'MENTOR', 'VIEWER'] }, isActive: true },
      select: { id: true, name: true, email: true, role: true, canSendEmails: true, emailSignOffTitle: true },
      orderBy: [{ canSendEmails: 'desc' }, { name: 'asc' }],
    });
  }

  async updateSender(userId: string, input: { canSendEmails?: boolean; emailSignOffTitle?: string | null }) {
    const target = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, role: true } });
    if (!target) throw new NotFoundException('User not found.');
    if (target.role === 'STUDENT') throw new BadRequestException('Students cannot send emails.');
    const data: { canSendEmails?: boolean; emailSignOffTitle?: string | null } = {};
    if (input.canSendEmails !== undefined) data.canSendEmails = input.canSendEmails;
    if (input.emailSignOffTitle !== undefined) data.emailSignOffTitle = this.cleanTitle(input.emailSignOffTitle);
    return this.prisma.user.update({
      where: { id: userId },
      data,
      select: { id: true, name: true, email: true, role: true, canSendEmails: true, emailSignOffTitle: true },
    });
  }

  async setMyTitle(userId: string, title: string | null) {
    return this.prisma.user.update({
      where: { id: userId },
      data: { emailSignOffTitle: this.cleanTitle(title) },
      select: { emailSignOffTitle: true },
    });
  }

  private cleanTitle(title: string | null): string | null {
    if (title === null) return null;
    const t = title.trim();
    if (t.length > 120) throw new BadRequestException('The sign-off line must be 120 characters or fewer.');
    return t || null;
  }
}
