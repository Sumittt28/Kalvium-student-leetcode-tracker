/**
 * Who can open a student's submission timeline, through the REAL app (the compiled server, real
 * login and guards, real mentor-campus scope, over HTTP against Postgres). Run `npm run build` first.
 *
 * ADMIN: any student. MENTOR: students at their own campuses only (others: "not found").
 * VIEWER and not signed in: nothing.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';

import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const PORT = 4000 + Math.floor(Math.random() * 900) + 100;
const BASE = `http://127.0.0.1:${PORT}`;
const SERVER_ENV = {
  ...process.env, PORT: String(PORT), NODE_ENV: 'test',
  JWT_ACCESS_SECRET: 'e2e-access-secret-0123456789abcdef0123456789abcdef',
  JWT_REFRESH_SECRET: 'e2e-refresh-secret-fedcba9876543210fedcba9876543210',
  QUEUE_DRIVER: 'inline', SYNC_ENABLED: 'false', CACHE_ENABLED: 'false', PERSIST_LOGS: 'false',
  THROTTLE_LIMIT: '100000', BCRYPT_ROUNDS: '4', LOG_LEVEL: 'error', PROVIDER_DRIVER: 'fake',
};
let server: ChildProcess | undefined;
const prisma = new PrismaClient();
const RUN = `e2e-tla-${Date.now()}`;
const PASSWORD = 'E2e!Passw0rd-2026';
const STAMP = Date.now().toString(36).toUpperCase();
const DAY = '2099-09-02';

type Who = 'admin' | 'mentorA' | 'mentorB' | 'viewer';
const ROLE: Record<Who, 'ADMIN' | 'MENTOR' | 'VIEWER'> = { admin: 'ADMIN', mentorA: 'MENTOR', mentorB: 'MENTOR', viewer: 'VIEWER' };
const userIds = {} as Record<Who, string>;
const tokens = {} as Record<Who, string>;
const emailOf = (w: Who) => `${RUN}-${w}@tla.invalid`.toLowerCase();
let http: ReturnType<typeof request>;
let campusA: string; let campusB: string; let studentA: string; let studentB: string;
const get = (w: Who | null, id: string, q = '') => {
  const r = http.get(`/api/v1/submission-timeline/students/${id}${q}`);
  return w ? r.set('Authorization', `Bearer ${tokens[w]}`) : r;
};

beforeAll(async () => {
  const main = path.resolve(__dirname, '../../../dist/main.js');
  server = spawn(process.execPath, [main], { env: SERVER_ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  server.stdout?.on('data', (d) => (log += d)); server.stderr?.on('data', (d) => (log += d));
  http = request(BASE);
  for (let i = 0; ; i++) {
    if (i > 90) throw new Error(`server did not start on ${BASE}. Did you run "npm run build"?\n${log.slice(-1500)}`);
    if (server.exitCode !== null) throw new Error(`server exited early:\n${log.slice(-1500)}`);
    try { if ((await fetch(`${BASE}/api/v1/auth/me`)).status === 401) break; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  campusA = (await prisma.campus.create({ data: { name: `${RUN} A`, code: `TA${STAMP}`.slice(0, 10) } })).id;
  campusB = (await prisma.campus.create({ data: { name: `${RUN} B`, code: `TB${STAMP}`.slice(0, 10) } })).id;
  const mk = async (key: string, campusId: string) =>
    (await prisma.student.create({ data: { name: `${RUN} ${key}`, email: `${RUN}-${key}@tla.invalid`, leetcodeUsername: `${RUN}-${key}`, campusId, status: 'ACTIVE' } })).id;
  studentA = await mk('sa', campusA); studentB = await mk('sb', campusB);
  for (const [sid, n] of [[studentA, 'a'], [studentB, 'b']] as const) {
    await prisma.submission.create({ data: { studentId: sid, providerSubmissionId: `${RUN}-${n}`, titleSlug: `${RUN}-p`.toLowerCase(), title: 'p', status: 'ACCEPTED', submittedAt: new Date(`${DAY}T10:01:00+05:30`), dayKey: DAY } });
  }
  const passwordHash = await bcrypt.hash(PASSWORD, 4);
  for (const w of Object.keys(ROLE) as Who[]) {
    userIds[w] = (await prisma.user.create({ data: { email: emailOf(w), name: `${RUN} ${w}`, passwordHash, role: ROLE[w], passwordChangedAt: new Date(), isActive: true } })).id;
  }
  await prisma.mentorCampus.create({ data: { userId: userIds.mentorA, campusId: campusA } });
  await prisma.mentorCampus.create({ data: { userId: userIds.mentorB, campusId: campusB } });
  for (const w of Object.keys(ROLE) as Who[]) {
    const res = await http.post('/api/v1/auth/login').send({ email: emailOf(w), password: PASSWORD });
    expect(res.status, `login ${w}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
    tokens[w] = res.body.accessToken as string;
  }
}, 120_000);

afterAll(async () => {
  await prisma.submission.deleteMany({ where: { studentId: { in: [studentA, studentB].filter(Boolean) } } }).catch(() => undefined);
  await prisma.mentorCampus.deleteMany({ where: { userId: { in: Object.values(userIds) } } }).catch(() => undefined);
  await prisma.student.deleteMany({ where: { id: { in: [studentA, studentB].filter(Boolean) } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: Object.values(userIds) } } }).catch(() => undefined);
  await prisma.campus.deleteMany({ where: { id: { in: [campusA, campusB].filter(Boolean) } } }).catch(() => undefined);
  server?.kill('SIGTERM');
  await prisma.$disconnect();
});

describe('submission timeline access', () => {
  it('an admin can open any student, and gets the day\'s rows', async () => {
    for (const id of [studentA, studentB]) {
      const res = await get('admin', id, `?day=${DAY}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.rows).toHaveLength(1);
      expect(res.body.rows[0]).toMatchObject({ n: 1, accepted: true, gapSeconds: null });
    }
  });
  it('a mentor can open a student at their own campus', async () => {
    expect((await get('mentorA', studentA, `?day=${DAY}`)).status).toBe(200);
    expect((await get('mentorB', studentB, `?day=${DAY}`)).status).toBe(200);
  });
  it('a mentor asking for a student at another campus gets "not found" and no data', async () => {
    const res = await get('mentorA', studentB, `?day=${DAY}`);
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain(RUN);
  });
  it('a read-only viewer cannot open it', async () => {
    expect([401, 403]).toContain((await get('viewer', studentA, `?day=${DAY}`)).status);
  });
  it('someone not signed in cannot', async () => {
    expect((await get(null, studentA, `?day=${DAY}`)).status).toBe(401);
  });
  it('a malformed day or id is a clean 400, not a crash', async () => {
    expect((await get('admin', studentA, '?day=yesterday')).status).toBe(400);
    expect((await get('admin', studentA, '?day=2099-13-45')).status).toBe(400);
    expect((await get('admin', 'not-a-uuid')).status).toBe(400);
  });
  it('with no day given it opens the latest day that has submissions', async () => {
    const res = await get('admin', studentA);
    expect(res.status).toBe(200);
    expect(res.body.day).toBe(DAY);
  });
});
