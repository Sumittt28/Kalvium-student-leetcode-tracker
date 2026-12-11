/**
 * The sync endpoints through the REAL app (the compiled server, real login and guards, a real fake-provider
 * sync) over HTTP. Run `npm run build` first. What matters here is what a scheduler, a mentor's open browser
 * tab and the Sync button each see, and that however many of them ask, one sync runs.
 *
 *  * `POST /sync/ensure-fresh`: ADMIN and MENTOR (a mentor is otherwise view-only: refreshing data is not an
 *    edit); a viewer and an anonymous caller are refused.
 *  * `POST /sync` (the button): an ordinary sync never doubles up.
 *  * `GET /sync/latest`: describes the full sync, not a one-student re-sync.
 *  * `POST /internal/sync/tick`: the scheduler endpoint. Needs the cron secret, answers fast, and is safe to
 *    call far more often than syncs are wanted.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';

import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const PORT = 4000 + Math.floor(Math.random() * 900) + 100;
const BASE = `http://127.0.0.1:${PORT}`;
const CRON_SECRET = 'e2e-cron-secret-0123456789abcdef0123456789abcdef';
const SERVER_ENV = {
  ...process.env, PORT: String(PORT), NODE_ENV: 'test',
  JWT_ACCESS_SECRET: 'e2e-access-secret-0123456789abcdef0123456789abcdef',
  JWT_REFRESH_SECRET: 'e2e-refresh-secret-fedcba9876543210fedcba9876543210',
  QUEUE_DRIVER: 'inline', SYNC_ENABLED: 'false', CACHE_ENABLED: 'false', PERSIST_LOGS: 'false',
  THROTTLE_LIMIT: '100000', BCRYPT_ROUNDS: '4', LOG_LEVEL: 'error', PROVIDER_DRIVER: 'fake', CRON_SECRET,
};
let server: ChildProcess | undefined;
const prisma = new PrismaClient();
const RUN = `e2e-sfa-${Date.now()}`;
const PASSWORD = 'E2e!Passw0rd-2026';
const IN_FLIGHT_OR_RECENT = () => ({ OR: [{ status: { in: ['QUEUED', 'RUNNING'] as never[] } }, { createdAt: { gt: new Date(Date.now() - 48 * 3600_000) } }] });

type Who = 'admin' | 'mentor' | 'viewer';
const ROLE: Record<Who, 'ADMIN' | 'MENTOR' | 'VIEWER'> = { admin: 'ADMIN', mentor: 'MENTOR', viewer: 'VIEWER' };
const userIds = {} as Record<Who, string>;
const tokens = {} as Record<Who, string>;
const studentIds: string[] = [];
const emailOf = (w: Who) => `${RUN}-${w}@sfa.invalid`.toLowerCase();
let http: ReturnType<typeof request>;
const as = (w: Who) => ({ Authorization: `Bearer ${tokens[w]}` });
const tick = (secret?: string, body: object = {}) => {
  const r = http.post('/api/v1/internal/sync/tick').send(body);
  return secret ? r.set('Authorization', `Bearer ${secret}`) : r;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitIdle(): Promise<void> {
  for (let i = 0; i < 120; i++) {
    if ((await prisma.syncJob.count({ where: { status: { in: ['QUEUED', 'RUNNING'] } } })) === 0) return;
    await sleep(500);
  }
  throw new Error('a sync did not finish');
}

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
    await sleep(1000);
  }
  for (let i = 0; i < 4; i++) {
    studentIds.push((await prisma.student.create({ data: { name: `${RUN} ${i}`, email: `${RUN}-${i}@sfa.invalid`, leetcodeUsername: `${RUN}-${i}`, status: 'ACTIVE' } })).id);
  }
  const passwordHash = await bcrypt.hash(PASSWORD, 4);
  for (const w of Object.keys(ROLE) as Who[]) {
    userIds[w] = (await prisma.user.create({ data: { email: emailOf(w), name: `${RUN} ${w}`, passwordHash, role: ROLE[w], passwordChangedAt: new Date(), isActive: true } })).id;
    const res = await http.post('/api/v1/auth/login').send({ email: emailOf(w), password: PASSWORD });
    expect(res.status, `login ${w}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
    tokens[w] = res.body.accessToken as string;
  }
  await prisma.syncJob.deleteMany({ where: IN_FLIGHT_OR_RECENT() });
}, 120_000);

afterAll(async () => {
  server?.kill('SIGTERM');
  await sleep(1500);
  await prisma.syncJob.deleteMany({ where: IN_FLIGHT_OR_RECENT() }).catch(() => undefined);
  await prisma.submission.deleteMany({ where: { studentId: { in: studentIds } } }).catch(() => undefined);
  await prisma.student.deleteMany({ where: { id: { in: studentIds } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: Object.values(userIds) } } }).catch(() => undefined);
  await prisma.$disconnect();
});

describe('POST /sync/ensure-fresh (the tool refreshing itself while it is open)', () => {
  it('a viewer and someone not signed in are refused', async () => {
    expect([401, 403]).toContain((await http.post('/api/v1/sync/ensure-fresh').set(as('viewer')).send({})).status);
    expect((await http.post('/api/v1/sync/ensure-fresh').send({})).status).toBe(401);
  });

  it('a malformed maxAgeMinutes is a clean 400', async () => {
    expect((await http.post('/api/v1/sync/ensure-fresh').set(as('admin')).send({ maxAgeMinutes: 0 })).status).toBe(400);
    expect((await http.post('/api/v1/sync/ensure-fresh').set(as('admin')).send({ maxAgeMinutes: 'soon' })).status).toBe(400);
    expect((await http.post('/api/v1/sync/ensure-fresh').set(as('admin')).send({ maxAgeMinutes: 100000 })).status).toBe(400);
  });

  it('an admin starts a sync when the data has never been synced, and it really runs', async () => {
    const res = await http.post('/api/v1/sync/ensure-fresh').set(as('admin')).send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.state).toBe('STARTED');
    expect(res.body.job).toMatchObject({ mode: 'INCREMENTAL', trigger: 'API' });
    await waitIdle();
    const done = await prisma.syncJob.findUniqueOrThrow({ where: { id: res.body.job.id } });
    expect(['COMPLETED', 'COMPLETED_WITH_ERRORS']).toContain(done.status);
  });

  it('asking again straight away is FRESH: nothing starts', async () => {
    const before = await prisma.syncJob.count();
    const res = await http.post('/api/v1/sync/ensure-fresh').set(as('mentor')).send({ maxAgeMinutes: 15 }); // a view-only mentor may refresh
    expect(res.status).toBe(200);
    expect(res.body.state).toBe('FRESH');
    expect(res.body.job).toBeNull();
    expect(res.body.lastFullSync.ageSeconds).toBeLessThan(120);
    expect(await prisma.syncJob.count()).toBe(before);
  });

  it('but a stricter caller (maxAge 1 minute) after a short wait is not FRESH if it is old enough', async () => {
    // age the last full sync by 10 minutes
    await prisma.syncJob.updateMany({ data: { finishedAt: new Date(Date.now() - 10 * 60_000), createdAt: new Date(Date.now() - 13 * 60_000) } });
    const res = await http.post('/api/v1/sync/ensure-fresh').set(as('admin')).send({ maxAgeMinutes: 5 });
    expect(res.body.state).toBe('STARTED');
    await waitIdle();
  });
});

describe('the Sync button: POST /sync', () => {
  it('two presses in a row make one sync, not two', async () => {
    await prisma.syncJob.deleteMany({ where: IN_FLIGHT_OR_RECENT() });
    const [a, b] = await Promise.all([http.post('/api/v1/sync').set(as('admin')).send({ mode: 'INCREMENTAL' }), http.post('/api/v1/sync').set(as('mentor')).send({ mode: 'INCREMENTAL' })]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.id).toBe(b.body.id);
    expect(await prisma.syncJob.count({ where: { trigger: 'MANUAL' } })).toBe(1);
    await waitIdle();
  });

  it('a press right after a sync finished reports that sync instead of starting another', async () => {
    const before = await prisma.syncJob.count();
    const res = await http.post('/api/v1/sync').set(as('admin')).send({});
    expect(res.status).toBe(201);
    expect(await prisma.syncJob.count()).toBe(before);
    expect(['COMPLETED', 'COMPLETED_WITH_ERRORS']).toContain(res.body.status);
  });

  it('a re-sync of chosen students is always started as asked (it is not a full sync)', async () => {
    const before = await prisma.syncJob.count();
    const res = await http.post('/api/v1/sync').set(as('admin')).send({ mode: 'INCREMENTAL', studentIds: [studentIds[0]] });
    expect(res.status).toBe(201);
    expect(res.body.totalStudents).toBe(1);
    expect(await prisma.syncJob.count()).toBe(before + 1);
    await waitIdle();
  });

  it('and that one-student job does not hijack the "Synced X ago" label', async () => {
    const latest = await http.get('/api/v1/sync/latest').set(as('viewer'));
    expect(latest.status).toBe(200);
    expect(latest.body.totalStudents).toBeGreaterThan(1);
  });

  it('a viewer still cannot start a sync', async () => {
    expect([401, 403]).toContain((await http.post('/api/v1/sync').set(as('viewer')).send({})).status);
  });
});

describe('POST /internal/sync/tick (the scheduler)', () => {
  it('refuses a caller without the cron secret, with a wrong one, or with a user token', async () => {
    expect([401, 403]).toContain((await tick()).status);
    expect([401, 403]).toContain((await tick('not-the-secret')).status);
    expect([401, 403]).toContain((await http.post('/api/v1/internal/sync/tick').set(as('admin')).send({})).status);
  });

  it('with the secret it answers quickly with the state, and starts a sync only when one is due', async () => {
    await prisma.syncJob.deleteMany({ where: IN_FLIGHT_OR_RECENT() });
    const t0 = Date.now();
    const first = await tick(CRON_SECRET);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body).toMatchObject({ ok: true, state: 'STARTED', maxAgeMinutes: 8 });
    expect(typeof first.body.jobId).toBe('string');
    expect(first.body.job).toBeUndefined(); // it reports the state, it does not ship the whole job
    await waitIdle();

    const second = await tick(CRON_SECRET);
    expect(second.body.state).toBe('FRESH');
    expect(second.body.jobId).toBeNull();
    expect(second.body.lastFullSyncAgeSeconds).toBeLessThan(120);
  });

  it('two schedulers ticking at the same moment still give one sync', async () => {
    await prisma.syncJob.deleteMany({ where: IN_FLIGHT_OR_RECENT() });
    const results = await Promise.all([tick(CRON_SECRET), tick(CRON_SECRET), tick(CRON_SECRET)]);
    expect(results.map((r) => r.body.state).filter((s) => s === 'STARTED')).toHaveLength(1);
    expect(await prisma.syncJob.count({ where: { trigger: 'CRON' } })).toBe(1);
    await waitIdle();
  });

  it('honours the age the scheduler asks for, and ignores nonsense', async () => {
    await prisma.syncJob.updateMany({ data: { finishedAt: new Date(Date.now() - 10 * 60_000), createdAt: new Date(Date.now() - 13 * 60_000) } });
    expect((await tick(CRON_SECRET, { maxAgeMinutes: 30 })).body).toMatchObject({ state: 'FRESH', maxAgeMinutes: 30 });
    expect((await tick(CRON_SECRET, { maxAgeMinutes: 'banana' })).body.maxAgeMinutes).toBe(8);
    expect((await tick(CRON_SECRET, { maxAgeMinutes: -5 })).body.maxAgeMinutes).toBe(8);
    expect((await tick(CRON_SECRET, { maxAgeMinutes: 99999 })).body.maxAgeMinutes).toBe(240);
    await waitIdle();
  });

  it('maxAgeMinutes 0 means "sync now": it starts one even though the data is fresh', async () => {
    await prisma.syncJob.updateMany({ data: { finishedAt: new Date(Date.now() - 30_000), createdAt: new Date(Date.now() - 4 * 60_000) } });
    const res = await tick(CRON_SECRET, { maxAgeMinutes: 0 });
    expect(res.body).toMatchObject({ state: 'STARTED', maxAgeMinutes: 0 });
    await waitIdle();
  });
});
