/**
 * Question Emails — the day's questions, one email per batch per cluster, built from the tool.
 *
 * Why this exists: the emails used to be typed by hand, and a person choosing, every day, which
 * set goes to which batch of which cluster (clusters run on different days) made mistakes. The
 * tool already knows the right answer — it is the assignment — so the email is *derived* from it
 * and can never disagree with what the tool tracks.
 *
 * What an email is
 *
 *  * One email per **cluster** per **batch** per day. A batch gets identical questions at every
 *    campus of a cluster, so one email covers them all. A campus that is in no cluster (SRM) is its
 *    own group.
 *  * **To**: the mentors of the campuses that have students in that batch (the campus manager and
 *    the coding-hours representatives are both mentors in Admin), plus the people who are always on
 *    it (configured, never hardcoded).
 *  * **Cc**: configured (e.g. programme leads).
 *  * **Bcc**: every active student of that batch at those campuses — Bcc, so students never see each
 *    other's addresses.
 *  * Students see only their own batch's questions.
 *
 * Safety: if the campuses of a cluster were given *different* questions for the same batch on the
 * same day, the email is flagged and blocked rather than guessed at. Nothing is sent from here;
 * this module only builds what a person reviews.
 *
 * Pure: no I/O, no clock reads.
 */

import type { DayKey } from './time';

export interface EmailPerson {
  name: string;
  email: string;
}

export interface QuestionEmailConfig {
  /** Always on the To line, in addition to the campus mentors. */
  toAlways: EmailPerson[];
  /** Always on the Cc line. */
  cc: EmailPerson[];
  /** Tokens: {date} = "2 Dec 2026", {dateShort} = "2/12/26", {batch} = "2". */
  subjectTemplate: string;
  /** The line under a sender's name when they have not set their own. */
  defaultSignOffTitle: string;
  /**
   * While on, "Open in Gmail" fills the message for the person clicking only: no campus staff, no
   * students. It is the safe default; an admin turns it off when the emails are ready to go live.
   */
  testMode: boolean;
}

export const DEFAULT_QUESTION_EMAIL_CONFIG: QuestionEmailConfig = {
  toAlways: [],
  cc: [],
  subjectTemplate: "Coding Hours 2.0 \u2013 Today's Exercise Questions ({date}) \u2013 Batch {batch}",
  defaultSignOffTitle: 'Program & Placement Operations',
  testMode: true,
};

// ---------------------------------------------------------------------------
// Inputs (plain data the API reads from the database)
// ---------------------------------------------------------------------------

export interface QuestionEmailAssignment {
  assignmentId: string;
  campusId: string;
  campusCode: string;
  campusName: string;
  /** `null` for a campus that is in no cluster. */
  cluster: number | null;
  /** `null` for an assignment made for a whole campus rather than one batch. */
  batchId: string | null;
  batchCode: string | null;
  problems: { position: number; title: string; titleSlug: string; difficulty: string }[];
}

export interface QuestionEmailStudent {
  campusId: string;
  batchId: string | null;
  name: string;
  email: string | null;
}

export interface QuestionEmailMentor {
  campusId: string;
  name: string;
  email: string;
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

export interface QuestionEmailQuestion {
  position: number;
  title: string;
  slug: string;
  url: string;
  difficulty: string;
}

export interface QuestionEmailDraft {
  /** `${groupKey}|${batchKey}` — stable for a given day. */
  key: string;
  /** "cluster-3" or "campus-SRM". */
  groupKey: string;
  /** Internal label only ("Cluster 3"); never shown to students. */
  groupLabel: string;
  /** The batch code at the campuses, e.g. "C2" or "BATCH-1". */
  batchKey: string;
  /** The number shown to students: "2". */
  batchLabel: string;
  campuses: { code: string; name: string; studentCount: number }[];
  questions: QuestionEmailQuestion[];
  to: EmailPerson[];
  cc: EmailPerson[];
  bcc: EmailPerson[];
  subject: string;
  /** Things a person should know before sending (not blocking). */
  warnings: string[];
  /** True when the email must not be sent as it stands (see `blockedReason`). */
  blocked: boolean;
  blockedReason: string | null;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const EMAIL_PATTERN = /^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[^\s@<>()[\],;:"]+$/;

export function normaliseAddress(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

export function isValidEmail(value: string | null | undefined): boolean {
  return EMAIL_PATTERN.test(normaliseAddress(value));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parts(dayKey: DayKey): { y: number; m: number; d: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey);
  if (!match) throw new Error(`Invalid day key: ${dayKey}`);
  return { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) };
}

/** "2 Dec 2026" (long) or "2/12/26" (short, day first). */
export function formatEmailDate(dayKey: DayKey, style: 'long' | 'short' = 'long'): string {
  const { y, m, d } = parts(dayKey);
  if (style === 'short') return `${d}/${m}/${String(y).slice(-2)}`;
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** The number a student recognises: "C2" -> "2", "BATCH-1" -> "1". Falls back to the code. */
export function batchLabelFromCode(code: string | null): string {
  if (!code) return 'All';
  const match = /(\d+)\s*$/.exec(code);
  return match ? String(Number(match[1])) : code;
}

export function renderSubject(template: string, dayKey: DayKey, batchLabel: string): string {
  return template
    .replace(/\{date\}/g, formatEmailDate(dayKey, 'long'))
    .replace(/\{dateShort\}/g, formatEmailDate(dayKey, 'short'))
    .replace(/\{batch\}/g, batchLabel);
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Drop blanks and invalid addresses, and collapse duplicates (case-insensitive), keeping the
 * first spelling of the name. Returns what was dropped so a person can be told.
 */
export function cleanPeople(list: readonly EmailPerson[]): { people: EmailPerson[]; invalid: EmailPerson[] } {
  const seen = new Set<string>();
  const people: EmailPerson[] = [];
  const invalid: EmailPerson[] = [];
  for (const person of list) {
    const email = normaliseAddress(person.email);
    if (!email) continue;
    if (!isValidEmail(email)) {
      invalid.push({ name: person.name, email: person.email });
      continue;
    }
    if (seen.has(email)) continue;
    seen.add(email);
    people.push({ name: (person.name ?? '').trim() || email, email });
  }
  return { people, invalid };
}

// ---------------------------------------------------------------------------
// Which emails exist, and who gets them
// ---------------------------------------------------------------------------

const questionUrl = (slug: string): string => `https://leetcode.com/problems/${slug}/`;

const signature = (problems: QuestionEmailAssignment['problems']): string =>
  [...problems]
    .sort((a, b) => a.position - b.position)
    .map((p) => p.titleSlug)
    .join(',');

export function buildQuestionEmails(input: {
  dayKey: DayKey;
  assignments: readonly QuestionEmailAssignment[];
  students: readonly QuestionEmailStudent[];
  mentors: readonly QuestionEmailMentor[];
  config: QuestionEmailConfig;
}): QuestionEmailDraft[] {
  const { dayKey, config } = input;

  // Group the day's assignments by (cluster-or-campus, batch).
  const buckets = new Map<string, { groupKey: string; groupLabel: string; batchKey: string; items: QuestionEmailAssignment[] }>();
  for (const a of input.assignments) {
    const groupKey = a.cluster !== null ? `cluster-${a.cluster}` : `campus-${a.campusCode}`;
    const groupLabel = a.cluster !== null ? `Cluster ${a.cluster}` : a.campusName;
    const batchKey = a.batchCode ?? 'ALL';
    const key = `${groupKey}|${batchKey}`;
    let bucket = buckets.get(key);
    if (!bucket) buckets.set(key, (bucket = { groupKey, groupLabel, batchKey, items: [] }));
    bucket.items.push(a);
  }

  const drafts: QuestionEmailDraft[] = [];

  for (const [key, bucket] of buckets) {
    // Who is in this batch at each campus that was given questions for it.
    const audience = bucket.items
      .map((a) => ({
        a,
        students: input.students.filter(
          (s) => s.campusId === a.campusId && (a.batchId === null || s.batchId === a.batchId),
        ),
      }))
      // An assignment nobody is in is not an email: there is nobody to send it to.
      .filter((x) => x.students.length > 0);
    if (audience.length === 0) continue;

    const warnings: string[] = [];

    // Every campus must have been given the same questions in the same order.
    const signatures = new Map<string, string[]>();
    for (const { a } of audience) {
      const sig = signature(a.problems);
      signatures.set(sig, [...(signatures.get(sig) ?? []), a.campusName]);
    }
    let blocked = false;
    let blockedReason: string | null = null;
    if (signatures.size > 1) {
      blocked = true;
      blockedReason =
        'Campuses in this cluster were given different questions for this batch today (' +
        [...signatures.values()].map((campuses) => campuses.join(' + ')).join(' vs ') +
        '). Fix the assignments before emailing.';
    }

    const reference = audience[0]!.a;
    const questions: QuestionEmailQuestion[] = [...reference.problems]
      .sort((x, y) => x.position - y.position)
      .map((p) => ({
        position: p.position,
        title: p.title,
        slug: p.titleSlug,
        url: questionUrl(p.titleSlug),
        difficulty: p.difficulty,
      }));
    if (questions.length === 0) {
      blocked = true;
      blockedReason = blockedReason ?? 'This assignment has no questions.';
    }

    const campusIds = new Set(audience.map((x) => x.a.campusId));
    const mentorList = input.mentors.filter((m) => campusIds.has(m.campusId)).map((m) => ({ name: m.name, email: m.email }));

    const bcc: EmailPerson[] = [];
    let studentsWithoutEmail = 0;
    for (const { students } of audience) {
      for (const s of students) {
        if (!s.email || !s.email.trim()) studentsWithoutEmail += 1;
        else bcc.push({ name: s.name, email: s.email });
      }
    }

    const toClean = cleanPeople([...mentorList, ...config.toAlways]);
    const ccClean = cleanPeople(config.cc);
    const bccClean = cleanPeople(bcc);

    // One address appears once, on the most visible line: To beats Cc beats Bcc.
    const inTo = new Set(toClean.people.map((p) => p.email));
    const cc = ccClean.people.filter((p) => !inTo.has(p.email));
    const inToOrCc = new Set([...inTo, ...cc.map((p) => p.email)]);
    const bccFinal = bccClean.people.filter((p) => !inToOrCc.has(p.email));

    if (studentsWithoutEmail > 0) warnings.push(`${studentsWithoutEmail} student(s) have no email address and will not receive this.`);
    const invalid = [...toClean.invalid, ...ccClean.invalid, ...bccClean.invalid];
    if (invalid.length > 0) warnings.push(`Skipped ${invalid.length} invalid address(es): ${invalid.map((p) => p.email || p.name).join(', ')}.`);
    if (mentorList.length === 0) warnings.push('No mentors are set for these campuses, so the To line has only the always-included people.');

    const batchLabel = batchLabelFromCode(bucket.batchKey === 'ALL' ? null : bucket.batchKey);

    drafts.push({
      key,
      groupKey: bucket.groupKey,
      groupLabel: bucket.groupLabel,
      batchKey: bucket.batchKey,
      batchLabel,
      campuses: audience.map(({ a, students }) => ({ code: a.campusCode, name: a.campusName, studentCount: students.length })),
      questions,
      to: toClean.people,
      cc,
      bcc: bccFinal,
      subject: renderSubject(config.subjectTemplate, dayKey, batchLabel),
      warnings,
      blocked,
      blockedReason,
    });
  }

  // Stable order: by cluster/campus, then batch.
  return drafts.sort((x, y) => {
    const gx = x.groupKey.startsWith('cluster-') ? Number(x.groupKey.slice(8)) : 1000;
    const gy = y.groupKey.startsWith('cluster-') ? Number(y.groupKey.slice(8)) : 1000;
    if (gx !== gy) return gx - gy;
    if (x.groupKey !== y.groupKey) return x.groupKey.localeCompare(y.groupKey);
    return x.batchKey.localeCompare(y.batchKey, undefined, { numeric: true });
  });
}

// ---------------------------------------------------------------------------
// The email a student reads
// ---------------------------------------------------------------------------

/**
 * The body, matching the layout the programme already sends: greeting, a bold "Batch - N", a
 * two-column bordered table (title | link), then the sender's sign-off.
 *
 * `logoUrl` is optional; the Gmail draft step embeds the logo itself.
 */
export function renderQuestionEmailBody(input: {
  batchLabel: string;
  questions: readonly { title: string; url: string }[];
  senderName: string;
  senderTitle: string;
  logoUrl?: string | null;
}): { html: string; text: string } {
  const safeUrl = (url: string): string => (/^https:\/\//i.test(url) ? url : '#');
  const rows = input.questions
    .map(
      (q) =>
        `<tr><td style="border:1px solid #000;padding:6px 8px;font-size:15px;">${escapeHtml(q.title)}</td>` +
        `<td style="border:1px solid #000;padding:6px 8px;font-size:15px;"><a href="${escapeHtml(safeUrl(q.url))}" style="color:#1155cc;">${escapeHtml(q.url)}</a></td></tr>`,
    )
    .join('');

  // Explicit paragraph spacing, so the preview in the tool and the pasted/drafted email look the same
  // whatever stylesheet the surrounding page (or mail client) applies.
  const para = 'margin:0 0 12px 0;';
  const html =
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222222;">` +
    `<p style="${para}">Dear Students,</p>` +
    `<p style="${para}">Please find below the Coding Hour practice questions for your batch for today.</p>` +
    `<p style="${para}">Please attempt the following questions and complete them as part of today's practice.</p>` +
    `<p style="${para}">Happy Coding!</p>` +
    `<p style="${para}"><b>Batch - ${escapeHtml(input.batchLabel)}</b></p>` +
    `<table style="border-collapse:collapse;width:100%;max-width:900px;margin:0 0 12px 0;">${rows}</table>` +
    `<p style="${para}">Warm regards,<br><b>${escapeHtml(input.senderName)}</b><br>${escapeHtml(input.senderTitle)}</p>` +
    (input.logoUrl ? `<p style="${para}"><img src="${escapeHtml(input.logoUrl)}" alt="Kalvium" width="160" style="display:block;"></p>` : '') +
    `</div>`;

  const text = [
    'Dear Students,',
    '',
    'Please find below the Coding Hour practice questions for your batch for today.',
    '',
    "Please attempt the following questions and complete them as part of today's practice.",
    '',
    'Happy Coding!',
    '',
    `Batch - ${input.batchLabel}`,
    ...input.questions.map((q) => `${q.title} - ${q.url}`),
    '',
    'Warm regards,',
    input.senderName,
    input.senderTitle,
  ].join('\n');

  return { html, text };
}

// ---------------------------------------------------------------------------
// Opening the email in Gmail
// ---------------------------------------------------------------------------

/**
 * A Gmail "new message" link with the recipients, subject and body already filled in.
 *
 * Limits that shape this function:
 *  * The body is **plain text**: a link cannot carry formatting, so the table is not in it (the page
 *    puts the formatted version on the clipboard instead).
 *  * Every address travels inside the link, and very long links can be refused. When the link would
 *    exceed `maxLength` the Bcc is left out and `bccIncluded` is false, so the caller can hand the
 *    Bcc over another way. To and Cc are never dropped.
 *  * `accountEmail` picks which signed-in Google account opens, so a sender with a personal account
 *    in the same browser still lands in their own Kalvium mailbox.
 */
export function buildGmailComposeUrl(input: {
  accountEmail?: string | null;
  to: readonly string[];
  cc?: readonly string[];
  bcc?: readonly string[];
  subject: string;
  body: string;
  maxLength?: number;
}): { url: string; length: number; bccIncluded: boolean } {
  const maxLength = input.maxLength ?? 6500;
  const join = (list: readonly string[] | undefined): string => (list ?? []).map((e) => e.trim()).filter(Boolean).join(',');
  const make = (withBcc: boolean): string => {
    const params: string[] = [];
    if (input.accountEmail) params.push(`authuser=${encodeURIComponent(input.accountEmail)}`);
    params.push('view=cm', 'fs=1', 'tf=1');
    const to = join(input.to);
    const cc = join(input.cc);
    const bcc = withBcc ? join(input.bcc) : '';
    if (to) params.push(`to=${encodeURIComponent(to)}`);
    if (cc) params.push(`cc=${encodeURIComponent(cc)}`);
    if (bcc) params.push(`bcc=${encodeURIComponent(bcc)}`);
    params.push(`su=${encodeURIComponent(input.subject)}`);
    params.push(`body=${encodeURIComponent(input.body)}`);
    return `https://mail.google.com/mail/?${params.join('&')}`;
  };

  const full = make(true);
  if (full.length <= maxLength || !join(input.bcc)) return { url: full, length: full.length, bccIncluded: true };
  const withoutBcc = make(false);
  return { url: withoutBcc, length: withoutBcc.length, bccIncluded: false };
}

/**
 * Who may prepare and record question emails: every ADMIN automatically, plus anyone an admin has
 * switched "can send emails" on for (typically a view-only mentor). Students never.
 *
 * ONE rule, used by the API guard and by every place the web app decides what to show, so what a
 * person sees and what the server allows can never drift apart. Strict on purpose: for a non-admin
 * only a literal `true` counts, and a missing user (profile still loading) is refused.
 */
export function canPrepareQuestionEmails(
  user: { role?: string | null; canSendEmails?: boolean | null } | null | undefined,
): boolean {
  if (!user) return false;
  if (user.role === 'STUDENT') return false;
  if (user.role === 'ADMIN') return true;
  return user.canSendEmails === true;
}
