/**
 * Who can reach Question Emails — verified through the REAL app: the compiled server (`dist/main.js`,
 * the thing that runs in production) is started as a child process, and real login, the real JWT
 * strategy (which re-reads the user from the database on every request), the real global guards and
 * `EmailSenderGuard` are exercised over HTTP against a real Postgres. (Nest's DI needs the decorator
 * metadata that only the compiler emits, so this runs the build rather than importing `AppModule`.)
 * Run `npm run build` first.
 *
 * Rule under test: every ADMIN automatically, plus anyone an admin switched "can send emails" on
 * for; students never. And the sidebar's data source (`GET /auth/me`) must tell the web app the
 * same thing the guard enforces, otherwise a person is shown a link that answers 403, or hidden
 * one that would have worked (the bug this suite was written for).
 */

import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';

import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { canPrepareQuestionEmails } from '@dsa/shared';

const PORT = 4000 + Math.floor(Math.random() * 900) + 100;
const BASE = `http://127.0.0.1:${PORT}`;
const SERVER_ENV = {
  ...process.env,
  PORT: String(PORT),
  NODE_ENV: 'test',
  JWT_ACCESS_SECRET: 'e2e-access-secret-0123456789abcdef0123456789abcdef',
  JWT_REFRESH_SECRET: 'e2e-refresh-secret-fedcba9876543210fedcba9876543210',
  QUEUE_DRIVER: 'inline',
  SYNC_ENABLED: 'false',
  CACHE_ENABLED: 'false',
  PERSIST_LOGS: 'false',
  THROTTLE_LIMIT: '100000',
  BCRYPT_ROUNDS: '4',
  LOG_LEVEL: 'error',
};
let server: ChildProcess | undefined;

const prisma = new PrismaClient();
const RUN = `e2e-qea-${Date.now()}`;
const PASSWORD = 'E2e!Passw0rd-2026';
const DAY = '2026-12-02';

type Who = 'adminOff' | 'adminNever' | 'adminOn' | 'mentorOff' | 'mentorOn' | 'viewerOff' | 'viewerOn' | 'student';
const SPEC: Record<Who, { role: 'ADMIN' | 'MENTOR' | 'VIEWER' | 'STUDENT'; canSendEmails: boolean; allowed: boolean }> = {
  adminOff: { role: 'ADMIN', canSendEmails: false, allowed: true }, // the reported bug: an admin without the switch
  adminNever: { role: 'ADMIN', canSendEmails: false, allowed: true },
  adminOn: { role: 'ADMIN', canSendEmails: true, allowed: true },
  mentorOff: { role: 'MENTOR', canSendEmails: false, allowed: false },
  mentorOn: { role: 'MENTOR', canSendEmails: true, allowed: true },
  viewerOff: { role: 'VIEWER', canSendEmails: false, allowed: false },
  viewerOn: { role: 'VIEWER', canSendEmails: true, allowed: true }, // Laxmi's kind of account: view-only + switch
  student: { role: 'STUDENT', canSendEmails: true, allowed: false },
};

const ids = {} as Record<Who, string>;
const tokens = {} as Record<Who, string>;
const emailOf = (w: Who): string => `${RUN}-${w}@qea.invalid`.toLowerCase(); // login lower-cases emails
let http: ReturnType<typeof request>;

const login = async (w: Who): Promise<string> => {
  const res = await http.post('/api/v1/auth/login').send({ email: emailOf(w), password: PASSWORD });
  expect(res.status, `login ${w}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
  return res.body.accessToken as string;
};
const get = (path: string, w: Who) => http.get(path).set('Authorization', `Bearer ${tokens[w]}`);

beforeAll(async () => {
  const main = path.resolve(__dirname, '../../../dist/main.js');
  server = spawn(process.execPath, [main], { env: SERVER_ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  server.stdout?.on('data', (d) => (log += d));
  server.stderr?.on('data', (d) => (log += d));
  http = request(BASE);
  for (let i = 0; ; i++) {
    if (i > 90) throw new Error(`server did not start on ${BASE}. Did you run "npm run build"?\n${log.slice(-1500)}`);
    if (server.exitCode !== null) throw new Error(`server exited early:\n${log.slice(-1500)}`);
    try { if ((await fetch(`${BASE}/api/v1/auth/me`)).status === 401) break; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }

  const passwordHash = await bcrypt.hash(PASSWORD, 4);
  for (const w of Object.keys(SPEC) as Who[]) {
    const s = SPEC[w];
    const user = await prisma.user.create({
      data: {
        email: emailOf(w),
        name: `${RUN} ${w}`,
        passwordHash,
        role: s.role,
        canSendEmails: s.canSendEmails,
        passwordChangedAt: new Date(), // not "still on the handed-over password"
        isActive: true,
      },
    });
    ids[w] = user.id;
  }
  // A student login must belong to an ACTIVE student, or the strategy rejects it with 401 before our guard runs.
  const campus = await prisma.campus.create({ data: { name: `${RUN} campus`, code: `Q${Date.now().toString(36).toUpperCase()}` } });
  const student = await prisma.student.create({
    data: { name: `${RUN} student`, email: emailOf('student'), leetcodeUsername: `${RUN}-s`, campusId: campus.id, status: 'ACTIVE' },
  });
  await prisma.user.update({ where: { id: ids.student }, data: { studentId: student.id } });

  for (const w of Object.keys(SPEC) as Who[]) if (w !== 'student') tokens[w] = await login(w);
}, 120_000);

afterAll(async () => {
  await prisma.questionEmailLog.deleteMany({ where: { dayKey: DAY, groupKey: 'cluster-1', batchKey: 'batch-1' } }).catch(() => undefined);
  await prisma.user.updateMany({ where: { id: ids.student }, data: { studentId: null } }).catch(() => undefined);
  await prisma.student.deleteMany({ where: { email: emailOf('student') } }).catch(() => undefined);
  await prisma.campus.deleteMany({ where: { name: `${RUN} campus` } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: Object.values(ids) } } }).catch(() => undefined);
  server?.kill('SIGTERM');
  await prisma.$disconnect();
});

describe('Question Emails access, through the real app', () => {
  it('a student cannot even sign in (portal disabled), so can never reach Question Emails', async () => {
    const res = await http.post('/api/v1/auth/login').send({ email: emailOf('student'), password: PASSWORD });
    expect([401, 403]).toContain(res.status);
  });

  for (const w of (Object.keys(SPEC) as Who[]).filter((x) => x !== 'student')) {
    const s = SPEC[w];

    it(`${w} (${s.role}, switch ${s.canSendEmails}) → the day's emails: ${s.allowed ? '200' : 'refused'}`, async () => {
      const res = await get(`/api/v1/question-emails/day?dayKey=${DAY}`, w);
      if (s.allowed) expect(res.status, JSON.stringify(res.body)).toBe(200);
      else expect([401, 403]).toContain(res.status);
    });

    it(`${w}: the profile the sidebar reads agrees with what the server allows`, async () => {
      const me = await get('/api/v1/auth/me', w);
      expect(me.status).toBe(200);
      // This is exactly what the web app evaluates to show/hide the "Question Emails" link.
      const visibleInSidebar = canPrepareQuestionEmails(me.body);
      expect(visibleInSidebar).toBe(s.allowed);
      // …and it must equal what the API actually does, so the link is never a dead end or a hidden door.
      const api = await get(`/api/v1/question-emails/day?dayKey=${DAY}`, w);
      expect(api.status === 200).toBe(visibleInSidebar);
    });
  }

  it('settings and the who-can-send list stay admin-only (an admin-only action is not opened up)', async () => {
    expect((await get('/api/v1/question-emails/settings', 'adminOff')).status).toBe(200);
    expect((await get('/api/v1/question-emails/senders', 'adminOff')).status).toBe(200);
    for (const w of ['mentorOn', 'viewerOn'] as Who[]) {
      expect((await get('/api/v1/question-emails/settings', w)).status, `${w} settings`).toBe(403);
      expect((await get('/api/v1/question-emails/senders', w)).status, `${w} senders`).toBe(403);
    }
  });

  it('a view-only sender may record a draft but still cannot write anything else', async () => {
    const mark = await http.post('/api/v1/question-emails/mark').set('Authorization', `Bearer ${tokens.viewerOn}`)
      .send({ dayKey: DAY, groupKey: 'cluster-1', batchKey: 'batch-1', action: 'DRAFT_CREATED' });
    expect(mark.status, 'allowed by @AllowsReadOnlyWrite on this route').not.toBe(403);
    const elsewhere = await http.put('/api/v1/question-emails/settings').set('Authorization', `Bearer ${tokens.viewerOn}`).send({});
    expect(elsewhere.status).toBe(403);
  });

  it('takes effect immediately on the SAME token: demote an admin → refused; switch a mentor on → allowed', async () => {
    // demote
    await prisma.user.update({ where: { id: ids.adminOff }, data: { role: 'MENTOR' } });
    expect([401, 403]).toContain((await get(`/api/v1/question-emails/day?dayKey=${DAY}`, 'adminOff')).status);
    await prisma.user.update({ where: { id: ids.adminOff }, data: { role: 'ADMIN' } });
    expect((await get(`/api/v1/question-emails/day?dayKey=${DAY}`, 'adminOff')).status).toBe(200);
    // grant the switch
    await prisma.user.update({ where: { id: ids.mentorOff }, data: { canSendEmails: true } });
    expect((await get(`/api/v1/question-emails/day?dayKey=${DAY}`, 'mentorOff')).status).toBe(200);
    await prisma.user.update({ where: { id: ids.mentorOff }, data: { canSendEmails: false } });
    expect((await get(`/api/v1/question-emails/day?dayKey=${DAY}`, 'mentorOff')).status).toBe(403);
  });

  it('an admin who is deactivated loses access at once', async () => {
    await prisma.user.update({ where: { id: ids.adminNever }, data: { isActive: false } });
    expect(await get(`/api/v1/question-emails/day?dayKey=${DAY}`, 'adminNever').then((r) => r.status)).toBe(401);
    await prisma.user.update({ where: { id: ids.adminNever }, data: { isActive: true } });
  });

  it('no token → 401', async () => {
    expect((await http.get(`/api/v1/question-emails/day?dayKey=${DAY}`)).status).toBe(401);
  });
});
