import { describe, expect, it } from 'vitest';

import {
  DEFAULT_QUESTION_EMAIL_CONFIG,
  batchLabelFromCode,
  buildGmailComposeUrl,
  buildQuestionEmails,
  canPrepareQuestionEmails,
  cleanPeople,
  escapeHtml,
  formatEmailDate,
  isValidEmail,
  renderQuestionEmailBody,
  renderSubject,
  type QuestionEmailAssignment,
  type QuestionEmailConfig,
  type QuestionEmailMentor,
  type QuestionEmailStudent,
} from './question-email';

const problems = (slugs: string[]) => slugs.map((s, i) => ({ position: i + 1, title: s.toUpperCase(), titleSlug: s, difficulty: 'EASY' }));

const asg = (over: Partial<QuestionEmailAssignment> & { campusId: string; campusCode: string; batchId: string | null; batchCode: string | null }): QuestionEmailAssignment => ({
  assignmentId: `${over.campusCode}-${over.batchCode}`,
  campusName: over.campusCode,
  cluster: 3,
  problems: problems(['a', 'b', 'c', 'd']),
  ...over,
});

const student = (campusId: string, batchId: string | null, email: string | null, name = email ?? 'x'): QuestionEmailStudent => ({ campusId, batchId, name, email });
const mentor = (campusId: string, name: string, email: string): QuestionEmailMentor => ({ campusId, name, email });

const config: QuestionEmailConfig = {
  ...DEFAULT_QUESTION_EMAIL_CONFIG,
  toAlways: [{ name: 'Sumit', email: 'sumit@k.com' }],
  cc: [{ name: 'Vishnu', email: 'vishnu@k.com' }, { name: 'Nanditha', email: 'nanditha@k.com' }],
};

describe('dates, labels and the subject', () => {
  it('formats the date long and short, day first', () => {
    expect(formatEmailDate('2026-12-02')).toBe('2 Dec 2026');
    expect(formatEmailDate('2026-12-02', 'short')).toBe('2/12/26');
    expect(formatEmailDate('2026-01-09', 'short')).toBe('9/1/26');
    expect(() => formatEmailDate('nope')).toThrow();
  });

  it('takes the number a student recognises from the batch code', () => {
    expect(batchLabelFromCode('C2')).toBe('2');
    expect(batchLabelFromCode('BATCH-1')).toBe('1');
    expect(batchLabelFromCode('AIFT')).toBe('AIFT');
    expect(batchLabelFromCode(null)).toBe('All');
  });

  it('fills the subject template: date and batch, never a cluster name', () => {
    const s = renderSubject(DEFAULT_QUESTION_EMAIL_CONFIG.subjectTemplate, '2026-12-02', '2');
    expect(s).toBe("Coding Hours 2.0 \u2013 Today's Exercise Questions (2 Dec 2026) \u2013 Batch 2");
    expect(s.toLowerCase()).not.toContain('cluster');
    expect(renderSubject('X ({dateShort}) B{batch}', '2026-12-02', '3')).toBe('X (2/12/26) B3');
  });
});

describe('people lists', () => {
  it('validates addresses', () => {
    expect(isValidEmail('a.b@kalvium.com')).toBe(true);
    expect(isValidEmail('  A@K.COM ')).toBe(true);
    expect(isValidEmail('no-at-sign')).toBe(false);
    expect(isValidEmail('a@b')).toBe(false);
    expect(isValidEmail('a b@c.com')).toBe(false);
    expect(isValidEmail(null)).toBe(false);
  });

  it('collapses duplicates case-insensitively, drops blanks and reports invalid ones', () => {
    const r = cleanPeople([
      { name: 'A', email: 'a@k.com' },
      { name: 'A again', email: ' A@K.com ' },
      { name: 'blank', email: '  ' },
      { name: 'bad', email: 'nope' },
    ]);
    expect(r.people).toEqual([{ name: 'A', email: 'a@k.com' }]);
    expect(r.invalid.map((p) => p.email)).toEqual(['nope']);
  });
});

describe('buildQuestionEmails', () => {
  // Cluster 3: RVU has batches C1,C2,C3; LPU only C2,C3 (no C1 students).
  const assignments = [
    asg({ campusId: 'rvu', campusCode: 'RVU', batchId: 'rvu-c1', batchCode: 'C1', problems: problems(['p1', 'p2', 'p3', 'p4']) }),
    asg({ campusId: 'rvu', campusCode: 'RVU', batchId: 'rvu-c2', batchCode: 'C2', problems: problems(['q1', 'q2', 'q3', 'q4']) }),
    asg({ campusId: 'lpu', campusCode: 'LPU', batchId: 'lpu-c2', batchCode: 'C2', problems: problems(['q1', 'q2', 'q3', 'q4']) }),
    asg({ campusId: 'rvu', campusCode: 'RVU', batchId: 'rvu-c3', batchCode: 'C3', problems: problems(['r1', 'r2', 'r3', 'r4']) }),
    asg({ campusId: 'lpu', campusCode: 'LPU', batchId: 'lpu-c3', batchCode: 'C3', problems: problems(['r1', 'r2', 'r3', 'r4']) }),
  ];
  const students = [
    student('rvu', 'rvu-c1', 'rvu.c1.1@k.com'),
    student('rvu', 'rvu-c2', 'rvu.c2.1@k.com'),
    student('lpu', 'lpu-c2', 'lpu.c2.1@k.com'),
    student('lpu', 'lpu-c2', 'lpu.c2.2@k.com'),
    student('rvu', 'rvu-c3', 'rvu.c3.1@k.com'),
    student('lpu', 'lpu-c3', 'lpu.c3.1@k.com'),
  ];
  const mentors = [
    mentor('rvu', 'Laxmi H', 'laxmi.h@k.com'),
    mentor('rvu', 'Punam', 'punam@k.com'),
    mentor('lpu', 'Bhupender', 'bhupender@k.com'),
  ];

  const drafts = buildQuestionEmails({ dayKey: '2026-12-02', assignments, students, mentors, config });
  const byKey = Object.fromEntries(drafts.map((d) => [d.key, d]));

  it('makes one email per batch for the cluster, in batch order', () => {
    expect(drafts.map((d) => d.key)).toEqual(['cluster-3|C1', 'cluster-3|C2', 'cluster-3|C3']);
    expect(drafts.every((d) => d.groupLabel === 'Cluster 3')).toBe(true);
  });

  it('puts the batch\'s questions in the email, in order, with links', () => {
    expect(byKey['cluster-3|C2']!.questions.map((q) => q.slug)).toEqual(['q1', 'q2', 'q3', 'q4']);
    expect(byKey['cluster-3|C2']!.questions[0]!.url).toBe('https://leetcode.com/problems/q1/');
    expect(byKey['cluster-3|C2']!.batchLabel).toBe('2');
  });

  it('only includes campuses that have students in the batch (no LPU on Batch 1)', () => {
    const c1 = byKey['cluster-3|C1']!;
    expect(c1.campuses.map((c) => c.code)).toEqual(['RVU']);
    expect(c1.to.map((p) => p.email)).toEqual(['laxmi.h@k.com', 'punam@k.com', 'sumit@k.com']);
    expect(c1.bcc.map((p) => p.email)).toEqual(['rvu.c1.1@k.com']);
  });

  it('covers both campuses in a batch both have: mentors of both on To, all their students on Bcc', () => {
    const c2 = byKey['cluster-3|C2']!;
    expect(c2.campuses.map((c) => c.code).sort()).toEqual(['LPU', 'RVU']);
    expect(c2.to.map((p) => p.email).sort()).toEqual(['bhupender@k.com', 'laxmi.h@k.com', 'punam@k.com', 'sumit@k.com']);
    expect(c2.bcc.map((p) => p.email).sort()).toEqual(['lpu.c2.1@k.com', 'lpu.c2.2@k.com', 'rvu.c2.1@k.com']);
  });

  it('keeps Cc to the configured people and Bcc to students only', () => {
    for (const d of drafts) {
      expect(d.cc.map((p) => p.email)).toEqual(['vishnu@k.com', 'nanditha@k.com']);
      expect(d.bcc.every((p) => p.email.includes('.c'))).toBe(true);
      expect(d.subject).toContain('Batch ' + d.batchLabel);
      expect(d.blocked).toBe(false);
    }
  });

  it('never repeats an address: To beats Cc beats Bcc', () => {
    const d = buildQuestionEmails({
      dayKey: '2026-12-02',
      assignments: [assignments[0]!],
      students: [student('rvu', 'rvu-c1', 'SUMIT@k.com'), student('rvu', 'rvu-c1', 'vishnu@k.com'), student('rvu', 'rvu-c1', 'kid@k.com')],
      mentors,
      config,
    })[0]!;
    expect(d.to.map((p) => p.email)).toContain('sumit@k.com');
    expect(d.cc.map((p) => p.email)).toEqual(['vishnu@k.com', 'nanditha@k.com']); // vishnu is a student too, but Cc
    expect(d.bcc.map((p) => p.email)).toEqual(['kid@k.com']); // the duplicates are gone from Bcc
  });

  it('blocks an email when campuses were given different questions for the same batch', () => {
    const bad = buildQuestionEmails({
      dayKey: '2026-12-02',
      assignments: [
        assignments[1]!,
        asg({ campusId: 'lpu', campusCode: 'LPU', batchId: 'lpu-c2', batchCode: 'C2', problems: problems(['q1', 'q2', 'WRONG', 'q4']) }),
      ],
      students,
      mentors,
      config,
    });
    expect(bad).toHaveLength(1);
    expect(bad[0]!.blocked).toBe(true);
    expect(bad[0]!.blockedReason).toMatch(/different questions/);
    expect(bad[0]!.blockedReason).toContain('RVU');
    expect(bad[0]!.blockedReason).toContain('LPU');
  });

  it('treats a different order of the same questions as different', () => {
    const r = buildQuestionEmails({
      dayKey: '2026-12-02',
      assignments: [assignments[1]!, asg({ campusId: 'lpu', campusCode: 'LPU', batchId: 'lpu-c2', batchCode: 'C2', problems: problems(['q2', 'q1', 'q3', 'q4']) })],
      students, mentors, config,
    });
    expect(r[0]!.blocked).toBe(true);
  });

  it('skips an assignment whose audience is empty, and warns about students without an address', () => {
    const r = buildQuestionEmails({
      dayKey: '2026-12-02',
      assignments: [assignments[0]!, assignments[1]!],
      students: [student('rvu', 'rvu-c1', null), student('rvu', 'rvu-c1', 'ok@k.com')],
      mentors, config,
    });
    expect(r.map((d) => d.key)).toEqual(['cluster-3|C1']); // C2 has nobody
    expect(r[0]!.warnings.join(' ')).toMatch(/1 student\(s\) have no email/);
    expect(r[0]!.bcc).toHaveLength(1);
  });

  it('keeps clusters apart and treats a campus with no cluster as its own group (SRM)', () => {
    const r = buildQuestionEmails({
      dayKey: '2026-12-02',
      assignments: [
        asg({ campusId: 'a', campusCode: 'ALU', cluster: 2, batchId: 'a1', batchCode: 'C1' }),
        asg({ campusId: 'v', campusCode: 'VELS', cluster: 1, batchId: 'v1', batchCode: 'C1', problems: problems(['x', 'y', 'z', 'w']) }),
        asg({ campusId: 's', campusCode: 'SRM', campusName: 'SRM University', cluster: null, batchId: 's1', batchCode: 'BATCH-1', problems: problems(['s1', 's2', 's3', 's4']) }),
      ],
      students: [student('a', 'a1', 'a@k.com'), student('v', 'v1', 'v@k.com'), student('s', 's1', 's@k.com')],
      mentors: [], config,
    });
    expect(r.map((d) => d.key)).toEqual(['cluster-1|C1', 'cluster-2|C1', 'campus-SRM|BATCH-1']);
    expect(r[2]!.groupLabel).toBe('SRM University');
    expect(r[2]!.batchLabel).toBe('1');
    expect(r[0]!.warnings.join(' ')).toMatch(/No mentors are set/);
  });

  it('reports invalid addresses instead of silently sending to them', () => {
    const r = buildQuestionEmails({
      dayKey: '2026-12-02', assignments: [assignments[0]!],
      students: [student('rvu', 'rvu-c1', 'bad address'), student('rvu', 'rvu-c1', 'good@k.com')],
      mentors, config,
    })[0]!;
    expect(r.bcc.map((p) => p.email)).toEqual(['good@k.com']);
    expect(r.warnings.join(' ')).toMatch(/invalid address/);
  });
});

describe('renderQuestionEmailBody', () => {
  const base = { batchLabel: '2', questions: [{ title: 'Two Sum', url: 'https://leetcode.com/problems/two-sum/' }], senderName: 'Laxmi T', senderTitle: 'Program & Placement Operations' };

  it('has the wording, a bold batch line, a bordered title|link table and the sign-off', () => {
    const { html, text } = renderQuestionEmailBody(base);
    expect(html).toContain('Dear Students,');
    expect(html).toContain('Please find below the Coding Hour practice questions for your batch for today.');
    expect(html).toContain('<b>Batch - 2</b>');
    expect(html).toContain('<table');
    expect(html).toContain('border:1px solid #000');
    expect(html).toContain('<a href="https://leetcode.com/problems/two-sum/"');
    expect(html).toContain('<b>Laxmi T</b>');
    expect(html).toContain('Program &amp; Placement Operations');
    expect(html).toContain('Happy Coding!');
    expect(text).toContain('Two Sum - https://leetcode.com/problems/two-sum/');
    expect(text).toContain('Batch - 2');
  });

  it('escapes everything it is given, so a title or name cannot inject markup', () => {
    const { html } = renderQuestionEmailBody({ ...base, senderName: '<img src=x onerror=alert(1)>', questions: [{ title: '<script>alert(1)</script>', url: 'javascript:alert(1)' }] });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('href="#"'); // a non-https link is neutralised
  });

  it('adds the logo only when one is given', () => {
    expect(renderQuestionEmailBody(base).html).not.toContain('<img');
    expect(renderQuestionEmailBody({ ...base, logoUrl: 'https://x.test/logo.gif' }).html).toContain('<img src="https://x.test/logo.gif"');
  });

  it('escapes the characters that matter', () => {
    expect(escapeHtml(`<a href="x">&'`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
  });
});

describe('buildGmailComposeUrl', () => {
  const base = { to: ['a@k.com', 'b@k.com'], cc: ['c@k.com'], bcc: ['s1@k.com', 's2@k.com'], subject: 'Coding Hours 2.0 \u2013 Batch 2', body: 'Dear Students,\n\nTwo Sum - https://leetcode.com/problems/two-sum/' };

  it('fills every field of a Gmail compose link, in the right account', () => {
    const { url, bccIncluded } = buildGmailComposeUrl({ ...base, accountEmail: 'laxmi.t@kalvium.com' });
    expect(url.startsWith('https://mail.google.com/mail/?')).toBe(true);
    expect(url).toContain('authuser=laxmi.t%40kalvium.com');
    expect(url).toContain('view=cm');
    expect(url).toContain('to=a%40k.com%2Cb%40k.com');
    expect(url).toContain('cc=c%40k.com');
    expect(url).toContain('bcc=s1%40k.com%2Cs2%40k.com');
    expect(url).toContain('su=Coding%20Hours%202.0%20%E2%80%93%20Batch%202');
    expect(url).toContain('body=Dear%20Students%2C%0A%0ATwo%20Sum');
    expect(bccIncluded).toBe(true);
  });

  it('encodes characters that would otherwise break the link', () => {
    const { url } = buildGmailComposeUrl({ ...base, subject: 'A & B #1 + more', body: 'x=1&y=2 #tag 50%' });
    expect(url).toContain('su=A%20%26%20B%20%231%20%2B%20more');
    expect(url).toContain('body=x%3D1%26y%3D2%20%23tag%2050%25');
    // nothing the sender typed can add a parameter of its own
    expect(url.split('&').filter((p) => p.startsWith('bcc=')).length).toBe(1);
  });

  it('leaves out empty fields and the account when none is given', () => {
    const { url } = buildGmailComposeUrl({ to: ['a@k.com'], subject: 's', body: 'b' });
    expect(url).not.toContain('cc=');
    expect(url).not.toContain('bcc=');
    expect(url).not.toContain('authuser');
  });

  it('drops the Bcc, and says so, when the link would be too long; To and Cc stay', () => {
    const bcc = Array.from({ length: 400 }, (_, i) => `student.number.${i}@kalvium.community`);
    const r = buildGmailComposeUrl({ ...base, bcc, maxLength: 4000 });
    expect(r.bccIncluded).toBe(false);
    expect(r.url).not.toContain('bcc=');
    expect(r.url).toContain('to=a%40k.com');
    expect(r.url).toContain('cc=c%40k.com');
    expect(r.length).toBeLessThanOrEqual(4000);
  });

  it('keeps the largest real batch (77 students) inside the default limit', () => {
    const bcc = Array.from({ length: 77 }, (_, i) => `firstname.lastname${i}.s76@kalvium.community`);
    const to = Array.from({ length: 9 }, (_, i) => `mentor.name${i}@kalvium.com`);
    const body = renderQuestionEmailBody({ batchLabel: '3', questions: Array.from({ length: 4 }, (_, i) => ({ title: `Some Question Title ${i}`, url: `https://leetcode.com/problems/some-question-title-${i}/` })), senderName: 'Laxmi T', senderTitle: 'Program & Placement Operations' }).text;
    const r = buildGmailComposeUrl({ accountEmail: 'laxmi.t@kalvium.com', to, cc: ['vishnu.murali@kalvium.com', 'nanditha.raghunathan@kalvium.com'], bcc, subject: "Coding Hours 2.0 \u2013 Today's Exercise Questions (2 Dec 2026) \u2013 Batch 3", body });
    expect(r.bccIncluded).toBe(true);
    expect(r.length).toBeLessThan(6500);
  });

  it('defaults to test mode on', () => {
    expect(DEFAULT_QUESTION_EMAIL_CONFIG.testMode).toBe(true);
  });
});

describe('canPrepareQuestionEmails', () => {
  it('lets every admin in automatically, with or without the per-person switch', () => {
    expect(canPrepareQuestionEmails({ role: 'ADMIN', canSendEmails: false })).toBe(true);
    expect(canPrepareQuestionEmails({ role: 'ADMIN' })).toBe(true);
    expect(canPrepareQuestionEmails({ role: 'ADMIN', canSendEmails: null })).toBe(true);
    expect(canPrepareQuestionEmails({ role: 'ADMIN', canSendEmails: true })).toBe(true);
  });

  it('lets a non-admin in only when an admin switched it on for them', () => {
    expect(canPrepareQuestionEmails({ role: 'MENTOR', canSendEmails: true })).toBe(true);
    expect(canPrepareQuestionEmails({ role: 'VIEWER', canSendEmails: true })).toBe(true);
    expect(canPrepareQuestionEmails({ role: 'MENTOR', canSendEmails: false })).toBe(false);
    expect(canPrepareQuestionEmails({ role: 'MENTOR' })).toBe(false);
    expect(canPrepareQuestionEmails({ role: 'VIEWER', canSendEmails: null })).toBe(false);
  });

  it('never lets a student in, whatever flags they carry', () => {
    expect(canPrepareQuestionEmails({ role: 'STUDENT', canSendEmails: true })).toBe(false);
    expect(canPrepareQuestionEmails({ role: 'STUDENT' })).toBe(false);
  });

  it('refuses a missing user (profile still loading / not signed in)', () => {
    expect(canPrepareQuestionEmails(undefined)).toBe(false);
    expect(canPrepareQuestionEmails(null)).toBe(false);
    expect(canPrepareQuestionEmails({})).toBe(false);
  });

  it('is strict about the switch: only literal true counts for non-admins', () => {
    expect(canPrepareQuestionEmails({ role: 'MENTOR', canSendEmails: 'true' as unknown as boolean })).toBe(false);
    expect(canPrepareQuestionEmails({ role: 'MENTOR', canSendEmails: 1 as unknown as boolean })).toBe(false);
  });
});
