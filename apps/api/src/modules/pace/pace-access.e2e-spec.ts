/**
 * Who can read and decide on pace flags: verified through the REAL app, the compiled server
 * (`dist/main.js`) started as a child process, with real login, the real JWT strategy, the real
 * global guards (roles, view-only) and the real mentor-campus scope, over HTTP against Postgres.
 * Run `npm run build` first. (Same method as the Question Emails access suite.)
 *
 * The rules under test:
 *  * ADMIN: reads any student's flags, records decisions, may recompute.
 *  * MENTOR: reads and decides for students at the campuses they were granted, and ONLY those: a
 *    student elsewhere answers "not found". A mentor is otherwise view-only, so deciding is a
 *    deliberate exception on this one route; recompute stays admin-only.
 *  * VIEWER and STUDENT: nothing, not even to read.
 *  * A decision is audited, and a refused one changes nothing.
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
  PROVIDER_DRIVER: 'fake',
};
let server: ChildProcess | undefined;

const prisma = new PrismaClient();
const RUN = `e2e-pacc-${Date.now()}`;
const PASSWORD = 'E2e!Passw0rd-2026';
const STAMP = Date.now().toString(36).toUpperCase();

type Who = 'admin' | 'mentorA' | 'mentorB' | 'mentorNone' | 'viewer';
const ROLE: Record<Who, 'ADMIN' | 'MENTOR' | 'VIEWER'> = { admin: 'ADMIN', mentorA: 'MENTOR', mentorB: 'MENTOR', mentorNone: 'MENTOR', viewer: 'VIEWER' };
const userIds = {} as Record<Who, string>;
const tokens = {} as Record<Who, string>;
const emailOf = (w: Who): string => `${RUN}-${w}@pacc.invalid`.toLowerCase();
let http: ReturnType<typeof request>;
let campusA: string;
let campusB: string;
let studentA: string;
let studentB: string;
let flagA: string;
let flagB: string;

const auth = (w: Who) => ({ Authorization: `Bearer ${tokens[w]}` });
const flagRow = (id: string) => prisma.paceFlag.findUniqueOrThrow({ where: { id } });
const reopen = (id: string) => prisma.paceFlag.update({ where: { id }, data: { status: 'OPEN', reviewedById: null, reviewedByName: null, reviewedAt: null, reviewNote: null } });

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

  campusA = (await prisma.campus.create({ data: { name: `${RUN} A`, code: `PA${STAMP}`.slice(0, 10) } })).id;
  campusB = (await prisma.campus.create({ data: { name: `${RUN} B`, code: `PB${STAMP}`.slice(0, 10) } })).id;
  const mk = async (key: string, campusId: string) =>
    (await prisma.student.create({ data: { name: `${RUN} ${key}`, email: `${RUN}-${key}@pacc.invalid`, leetcodeUsername: `${RUN}-${key}`, campusId, status: 'ACTIVE' } })).id;
  studentA = await mk('sa', campusA);
  studentB = await mk('sb', campusB);
  const flag = (studentId: string) => prisma.paceFlag.create({
    data: { studentId, dayKey: '2099-08-05', tier: 'REVIEW', firstTryAccepts: 8, fastFirstTry: 7, fastShare: 0.875, burstSize: 8, clusterCount: 0, evidence: { reasons: ['r'], examples: [] } },
  });
  flagA = (await flag(studentA)).id;
  flagB = (await flag(studentB)).id;

  const passwordHash = await bcrypt.hash(PASSWORD, 4);
  for (const w of Object.keys(ROLE) as Who[]) {
    userIds[w] = (await prisma.user.create({
      data: { email: emailOf(w), name: `${RUN} ${w}`, passwordHash, role: ROLE[w], passwordChangedAt: new Date(), isActive: true },
    })).id;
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
  const sids = [studentA, studentB].filter(Boolean);
  await prisma.paceFlag.deleteMany({ where: { studentId: { in: sids } } }).catch(() => undefined);
  await prisma.auditLog.deleteMany({ where: { actorId: { in: Object.values(userIds) } } }).catch(() => undefined);
  await prisma.mentorCampus.deleteMany({ where: { userId: { in: Object.values(userIds) } } }).catch(() => undefined);
  await prisma.student.deleteMany({ where: { id: { in: sids } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: Object.values(userIds) } } }).catch(() => undefined);
  await prisma.campus.deleteMany({ where: { id: { in: [campusA, campusB].filter(Boolean) } } }).catch(() => undefined);
  server?.kill('SIGTERM');
  await prisma.$disconnect();
});

describe('reading a student\'s pace flags', () => {
  const read = (w: Who, id: string) => http.get(`/api/v1/pace-flags/students/${id}`).set(auth(w));

  it('an admin can read any student', async () => {
    for (const id of [studentA, studentB]) {
      const res = await read('admin', id);
      expect(res.status).toBe(200);
      expect(res.body.flags).toHaveLength(1);
      expect(res.body.flags[0]).toMatchObject({ tier: 'REVIEW', status: 'OPEN', reasons: ['r'] });
    }
  });
  it('a mentor can read a student at their own campus', async () => {
    expect((await read('mentorA', studentA)).status).toBe(200);
    expect((await read('mentorB', studentB)).status).toBe(200);
  });
  it('a mentor asking for a student at another campus gets "not found", not "forbidden"', async () => {
    expect((await read('mentorA', studentB)).status).toBe(404);
    expect((await read('mentorB', studentA)).status).toBe(404);
  });
  it('a mentor with no campus granted sees no student at all', async () => {
    expect((await read('mentorNone', studentA)).status).toBe(404);
  });
  it('a read-only viewer cannot read them', async () => {
    expect([401, 403]).toContain((await read('viewer', studentA)).status);
  });
  it('someone not signed in cannot', async () => {
    expect((await http.get(`/api/v1/pace-flags/students/${studentA}`)).status).toBe(401);
  });
  it('a malformed id is a clean 400, not a crash', async () => {
    expect((await read('admin', 'not-a-uuid')).status).toBe(400);
  });
});

describe('recording a decision', () => {
  const decide = (w: Who, id: string, body: object) => http.post(`/api/v1/pace-flags/${id}/review`).set(auth(w)).send(body);

  it('an admin can, and the decision names them', async () => {
    const res = await decide('admin', flagA, { status: 'REVIEWED', note: 'looked' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await flagRow(flagA)).toMatchObject({ status: 'REVIEWED', reviewedByName: `${RUN} admin`, reviewNote: 'looked' });
    await reopen(flagA);
  });

  it('a mentor CAN decide for a student at their own campus, even though mentors are otherwise view-only', async () => {
    const res = await decide('mentorA', flagA, { status: 'FALSE_POSITIVE', note: 'works in an IDE' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await flagRow(flagA)).toMatchObject({ status: 'FALSE_POSITIVE', reviewedById: userIds.mentorA, reviewedByName: `${RUN} mentorA` });
    await reopen(flagA);
  });

  it('a mentor cannot decide for a student at another campus, and nothing changes', async () => {
    const res = await decide('mentorA', flagB, { status: 'FALSE_POSITIVE' });
    expect(res.status).toBe(404);
    expect((await flagRow(flagB)).status).toBe('OPEN');
    expect((await decide('mentorNone', flagA, { status: 'REVIEWED' })).status).toBe(404);
    expect((await flagRow(flagA)).status).toBe('OPEN');
  });

  it('a read-only viewer cannot decide, and nothing changes', async () => {
    const res = await decide('viewer', flagA, { status: 'FALSE_POSITIVE' });
    expect([401, 403]).toContain(res.status);
    expect((await flagRow(flagA)).status).toBe('OPEN');
  });

  it('someone not signed in cannot', async () => {
    expect((await http.post(`/api/v1/pace-flags/${flagA}/review`).send({ status: 'REVIEWED' })).status).toBe(401);
  });

  it('refuses a decision it does not know, an over-long note and a missing status', async () => {
    expect((await decide('admin', flagA, { status: 'DELETED' })).status).toBe(400);
    expect((await decide('admin', flagA, { status: 'REVIEWED', note: 'x'.repeat(501) })).status).toBe(400);
    expect((await decide('admin', flagA, {})).status).toBe(400);
    expect((await flagRow(flagA)).status).toBe('OPEN');
  });

  it('answers 404 for a flag that does not exist, and 400 for a malformed id', async () => {
    expect((await decide('admin', '00000000-0000-4000-8000-000000000000', { status: 'REVIEWED' })).status).toBe(404);
    expect((await decide('admin', 'nope', { status: 'REVIEWED' })).status).toBe(400);
  });

  it('is written to the audit log, with who did it', async () => {
    await decide('mentorB', flagB, { status: 'CONFIRMED' });
    const entry = await prisma.auditLog.findFirst({ where: { action: 'PACE_FLAG_REVIEWED', actorId: userIds.mentorB }, orderBy: { createdAt: 'desc' } });
    expect(entry).toBeTruthy();
    expect(entry!.entityType).toBe('PaceFlag');
    await reopen(flagB);
  });
});

describe('recomputing', () => {
  it('stays admin-only: a mentor, even with view access to the campus, cannot', async () => {
    expect((await http.post('/api/v1/pace-flags/recompute').set(auth('mentorA')).send({})).status).toBe(403);
    expect((await http.post('/api/v1/pace-flags/recompute').set(auth('viewer')).send({})).status).toBe(403);
    expect((await http.post('/api/v1/pace-flags/recompute').send({})).status).toBe(401);
  });
});
