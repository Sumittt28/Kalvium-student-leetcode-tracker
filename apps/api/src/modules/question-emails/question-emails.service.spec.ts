import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { QuestionEmailsService } from './question-emails.service';

const user = { id: 'u1', email: 'sender@k.com', name: 'Laxmi T', role: 'MENTOR', canSendEmails: true } as never;

/** A small stand-in for the database: just the calls the service makes. */
function fakePrisma(over: Record<string, unknown> = {}) {
  const settings = new Map<string, unknown>();
  const logs: Record<string, unknown>[] = [];
  const p = {
    setting: {
      findUnique: async ({ where }: { where: { key: string } }) => (settings.has(where.key) ? { value: settings.get(where.key) } : null),
      upsert: async ({ where, create }: { where: { key: string }; create: { value: unknown } }) => { settings.set(where.key, create.value); return { key: where.key }; },
    },
    campus: {
      findMany: async () => [
        { id: 'rvu', code: 'RVU', name: 'RV University', cluster: 3, sortOrder: 0 },
        { id: 'lpu', code: 'LPU', name: 'Lovely Professional University', cluster: 3, sortOrder: 1 },
        { id: 'kare', code: 'KALASALINGAM', name: 'Kalasalingam', cluster: 4, sortOrder: 0 },
        { id: 'srm', code: 'SRM', name: 'SRM University', cluster: null, sortOrder: 0 },
      ],
    },
    assignment: {
      findMany: async () => [
        { id: 'a1', campusId: 'rvu', batchId: 'rvu-c2', batch: { code: 'C2' }, problems: [{ position: 1, problem: { title: 'Two Sum', titleSlug: 'two-sum', difficulty: 'EASY' } }] },
        { id: 'a2', campusId: 'lpu', batchId: 'lpu-c2', batch: { code: 'C2' }, problems: [{ position: 1, problem: { title: 'Two Sum', titleSlug: 'two-sum', difficulty: 'EASY' } }] },
      ],
    },
    student: {
      findMany: async () => [
        { campusId: 'rvu', batchId: 'rvu-c2', name: 'A', email: 'a@k.com' },
        { campusId: 'lpu', batchId: 'lpu-c2', name: 'B', email: 'b@k.com' },
      ],
    },
    mentorCampus: {
      findMany: async () => [
        { campusId: 'rvu', user: { name: 'Laxmi H', email: 'laxmi.h@k.com' } },
        { campusId: 'lpu', user: { name: 'Bhupender', email: 'bhu@k.com' } },
        { campusId: 'kare', user: { name: 'Navaneeth', email: 'nav@k.com' } },
      ],
    },
    user: {
      findUnique: async () => ({ name: 'Laxmi T', emailSignOffTitle: null }),
      findMany: async () => [],
      update: async ({ data }: { data: unknown }) => data,
    },
    questionEmailLog: {
      findMany: async () => logs,
      upsert: async ({ create, update, where }: { create: Record<string, unknown>; update: Record<string, unknown>; where: unknown }) => {
        const existing = logs.find((l) => l.dayKey === create.dayKey && l.groupKey === create.groupKey && l.batchKey === create.batchKey);
        if (existing) { Object.assign(existing, update); return existing; }
        const row = { ...create }; logs.push(row); void where; return row;
      },
    },
    ...over,
  };
  return { prisma: p as never, settings, logs };
}

describe('QuestionEmailsService', () => {
  it('builds one cluster email per batch, with the mentors of those campuses and the students', async () => {
    const { prisma, settings } = fakePrisma();
    settings.set('questionEmails.config', { toAlways: [{ name: 'Sumit', email: 'sumit@k.com' }], cc: [{ name: 'Vishnu', email: 'vishnu@k.com' }] });
    const day = await new QuestionEmailsService(prisma).day(user, '2026-12-02');
    const c3 = day.groups.find((g) => g.groupKey === 'cluster-3')!;
    expect(c3.emails).toHaveLength(1);
    const e = c3.emails[0]!;
    expect(e.batchLabel).toBe('2');
    expect(e.campuses.map((c) => c.code).sort()).toEqual(['LPU', 'RVU']);
    expect(e.to.map((p) => p.email).sort()).toEqual(['bhu@k.com', 'laxmi.h@k.com', 'sumit@k.com']); // not Kalasalingam's mentor
    expect(e.cc.map((p) => p.email)).toEqual(['vishnu@k.com']);
    expect(e.bcc.map((p) => p.email).sort()).toEqual(['a@k.com', 'b@k.com']);
    expect(e.subject).toBe("Coding Hours 2.0 \u2013 Today's Exercise Questions (2 Dec 2026) \u2013 Batch 2");
    expect(day.sender).toMatchObject({ name: 'Laxmi T', title: 'Program & Placement Operations' });
  });

  it('lists every group, and says why a group with nothing has nothing', async () => {
    const { prisma } = fakePrisma();
    const wed = await new QuestionEmailsService(prisma).day(user, '2026-12-02');
    expect(wed.groups.map((g) => g.groupKey)).toEqual(['cluster-3', 'cluster-4', 'campus-SRM']);
    expect(wed.groups.find((g) => g.groupKey === 'cluster-4')!.note).toMatch(/No questions are assigned/);
    expect(wed.groups.find((g) => g.groupKey === 'cluster-3')!.note).toBeNull();

    const sun = await new QuestionEmailsService(prisma).day(user, '2026-12-06');
    expect(sun.isSunday).toBe(true);
    expect(sun.groups.find((g) => g.groupKey === 'cluster-4')!.note).toMatch(/Sunday/);
  });

  it('rejects a bad date', async () => {
    const { prisma } = fakePrisma();
    await expect(new QuestionEmailsService(prisma).day(user, '2/12/26')).rejects.toBeInstanceOf(BadRequestException);
    await expect(new QuestionEmailsService(prisma).day(user, '2026-13-45')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('records a draft and a send separately, who did it, and can undo either', async () => {
    const { prisma, logs } = fakePrisma();
    const svc = new QuestionEmailsService(prisma);
    const base = { dayKey: '2026-12-02', groupKey: 'cluster-3', batchKey: 'C2' };
    const d = await svc.mark(user, { ...base, action: 'DRAFT_CREATED' });
    expect(d.draftCreatedBy).toBe('Laxmi T');
    expect(d.sentMarkedAt).toBeNull();
    const s = await svc.mark(user, { ...base, action: 'SENT' });
    expect(s.draftCreatedBy).toBe('Laxmi T'); // the draft record survives the send
    expect(s.sentMarkedBy).toBe('Laxmi T');
    expect(logs).toHaveLength(1); // one row per email, not one per action
    const c = await svc.mark(user, { ...base, action: 'CLEAR_SENT' });
    expect(c.sentMarkedAt).toBeNull();
    expect(c.draftCreatedBy).toBe('Laxmi T');
  });

  it('shows the recorded status on the day view', async () => {
    const { prisma } = fakePrisma();
    const svc = new QuestionEmailsService(prisma);
    await svc.mark(user, { dayKey: '2026-12-02', groupKey: 'cluster-3', batchKey: 'C2', action: 'SENT' });
    const e = (await svc.day(user, '2026-12-02')).groups.find((g) => g.groupKey === 'cluster-3')!.emails[0]!;
    expect(e.status.sentMarkedBy).toBe('Laxmi T');
    expect(e.status.draftCreatedAt).toBeNull();
  });

  it('refuses malformed keys when recording', async () => {
    const { prisma } = fakePrisma();
    const svc = new QuestionEmailsService(prisma);
    await expect(svc.mark(user, { dayKey: '2026-12-02', groupKey: 'drop table', batchKey: 'C2', action: 'SENT' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.mark(user, { dayKey: '2026-12-02', groupKey: 'cluster-3', batchKey: 'bad key!', action: 'SENT' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('settings: defaults, merging, and validation', async () => {
    const { prisma } = fakePrisma();
    const svc = new QuestionEmailsService(prisma);
    expect((await svc.getConfig()).subjectTemplate).toContain('{batch}');
    expect((await svc.getConfig()).testMode).toBe(true); // nothing saved yet: the safe default
    const saved = await svc.saveConfig({ cc: [{ name: 'V', email: 'V@K.com' }, { name: 'dup', email: 'v@k.com' }] });
    expect(saved.cc).toEqual([{ name: 'V', email: 'v@k.com' }]); // cleaned and de-duplicated
    expect((await svc.getConfig()).cc).toHaveLength(1);
    await expect(svc.saveConfig({ cc: [{ name: 'bad', email: 'nope' }] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.saveConfig({ subjectTemplate: 'No batch here' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.saveConfig({ defaultSignOffTitle: '  ' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('test mode: on by default, stays on unless explicitly turned off, and is reported on the day view', async () => {
    const { prisma, settings } = fakePrisma();
    const svc = new QuestionEmailsService(prisma);
    expect((await svc.day(user, '2026-12-02')).testMode).toBe(true);
    settings.set('questionEmails.config', { cc: [] }); // an older saved config with no testMode
    expect((await svc.getConfig()).testMode).toBe(true);
    await svc.saveConfig({ testMode: false });
    expect((await svc.day(user, '2026-12-02')).testMode).toBe(false);
    await svc.saveConfig({ cc: [] }); // saving something else must not flip it back
    expect((await svc.getConfig()).testMode).toBe(false);
    await expect(svc.saveConfig({ testMode: 'no' as never })).rejects.toBeInstanceOf(BadRequestException);
  });
});
