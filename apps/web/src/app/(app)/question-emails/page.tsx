'use client';

/**
 * Question Emails — the day's questions as ready-to-send emails.
 *
 * One email per batch per cluster. Everything on this page is derived from the day's assignments
 * on the server, so what is emailed can never differ from what the tool tracks. Nothing is sent
 * from here: a person reviews the email, then copies it (or, once the Gmail step is connected,
 * opens it as a draft in their own mailbox) and presses Send themselves.
 *
 * Access: every admin, plus anyone an admin has switched "can send emails" on for.
 */

import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, Check, ChevronDown, ChevronRight, Copy, ExternalLink, Mail, Send } from 'lucide-react';
import { buildGmailComposeUrl, canPrepareQuestionEmails, renderQuestionEmailBody, type EmailPerson, type QuestionEmailConfig } from '@dsa/shared';

import { api, type QuestionEmailGroup, type QuestionEmailItem } from '@/lib/api';
import { todayKey } from '@/lib/utils';
import { Badge, Button, Card, CardHeader, EmptyState, ErrorState, TableSkeleton } from '@/components/ui';

const LOGO_PATH = '/email/kalvium-logo.gif';

const formatWhen = (iso: string | null): string =>
  iso
    ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' })
    : '';

const listText = (people: EmailPerson[]): string => people.map((p) => p.email).join(', ');

async function copyRich(html: string, text: string): Promise<boolean> {
  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([text], { type: 'text/plain' }),
        }),
      ]);
      return true;
    }
  } catch {
    /* fall through to the plain-text fallback */
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

async function copyPlain(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function QuestionEmailsPage() {
  const [dayKey, setDayKey] = useState(todayKey());
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });
  const allowed = canPrepareQuestionEmails(me.data);
  const isAdmin = me.data?.role === 'ADMIN';

  const day = useQuery({
    queryKey: ['question-emails', dayKey],
    queryFn: () => api.questionEmailsDay(dayKey),
    enabled: allowed && /^\d{4}-\d{2}-\d{2}$/.test(dayKey),
  });

  if (me.isLoading) return <TableSkeleton rows={4} cols={3} />;

  if (!allowed) {
    return (
      <Card>
        <EmptyState
          icon={<Mail className="size-8" aria-hidden />}
          title="You don't have access to Question Emails"
          description="Admins always have access. Everyone else needs an admin to turn on “can send emails” for their account (Question Emails › Settings & who can send)."
        />
        {isAdmin && <div className="border-t border-[var(--color-border)] p-5"><AdminPanel /></div>}
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold tracking-tight">Question Emails</h1>
        <p className="mt-1 max-w-3xl text-xs text-[var(--color-fg-muted)]">
          One email per batch per cluster, built from the day&apos;s assignments, so it always matches what the tool
          tracks. Check it, then send it from your own mailbox. Students are in Bcc and see only their own batch.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-4">
        <label className="text-xs text-[var(--color-fg-muted)]">
          Day
          <input
            type="date"
            value={dayKey}
            onChange={(e) => setDayKey(e.target.value)}
            className="mt-1 block rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] px-2 py-1.5 text-sm"
          />
        </label>
        {day.data && <SignOffBox sender={day.data.sender} />}
      </div>

      {day.data?.testMode ? (
        <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            <b>Test mode is on.</b> <b>Open in Gmail</b> fills the message for <b>you only</b> (no campus staff, no students), so you can
            check it safely. An admin turns this off in Settings when the emails are ready to go live.
          </span>
        </div>
      ) : (
        <div className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface-sunken)] px-3 py-2 text-xs text-[var(--color-fg-muted)]">
          <b className="text-[var(--color-fg)]">Live.</b> <b>Open in Gmail</b> fills the real To, Cc and Bcc in your own Gmail. Check it, then press Send.
          The formatted table is copied to your clipboard: to use it, select the message text and paste.
        </div>
      )}

      {day.isLoading && <TableSkeleton rows={4} cols={3} />}
      {day.error && <ErrorState error={day.error} onRetry={() => void day.refetch()} />}

      {day.data && (
        <div className="space-y-6">
          {day.data.groups.map((g) => (
            <GroupCard key={g.groupKey} group={g} dayKey={dayKey} sender={day.data.sender} accountEmail={me.data?.email ?? ''} testMode={day.data.testMode} />
          ))}
        </div>
      )}

      {isAdmin && <AdminPanel />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The sender's own sign-off line
// ---------------------------------------------------------------------------

function SignOffBox({ sender }: { sender: { name: string; title: string; customTitle: string | null } }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState(sender.customTitle ?? '');
  const save = useMutation({
    mutationFn: () => api.setMyEmailTitle(title),
    onSuccess: () => {
      toast.success('Sign-off saved');
      void qc.invalidateQueries({ queryKey: ['question-emails'] });
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : 'Could not save'),
  });
  return (
    <div className="text-xs text-[var(--color-fg-muted)]">
      Emails are signed <b className="text-[var(--color-fg)]">{sender.name}</b>, with this line under your name:
      <div className="mt-1 flex items-center gap-2">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={sender.title}
          maxLength={120}
          className="w-72 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] px-2 py-1.5 text-sm"
        />
        <Button onClick={() => save.mutate()} loading={save.isPending} disabled={title === (sender.customTitle ?? '')}>
          Save
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// One cluster
// ---------------------------------------------------------------------------

function GroupCard({ group, dayKey, sender, accountEmail, testMode }: { group: QuestionEmailGroup; dayKey: string; sender: { name: string; title: string }; accountEmail: string; testMode: boolean }) {
  return (
    <Card>
      <CardHeader
        title={`${group.label} \u00B7 ${group.campuses.map((c) => c.code).join(', ')}`}
        description={group.emails.length > 0 ? `${group.emails.length} email${group.emails.length === 1 ? '' : 's'} for this day` : undefined}
      />
      {group.emails.length === 0 ? (
        <p className="px-5 py-4 text-sm text-[var(--color-fg-muted)]">{group.note}</p>
      ) : (
        <div className="divide-y divide-[var(--color-border)]">
          {group.emails.map((email) => (
            <EmailRow key={email.key} email={email} dayKey={dayKey} sender={sender} accountEmail={accountEmail} testMode={testMode} />
          ))}
        </div>
      )}
    </Card>
  );
}

function EmailRow({ email, dayKey, sender, accountEmail, testMode }: { email: QuestionEmailItem; dayKey: string; sender: { name: string; title: string }; accountEmail: string; testMode: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [showPeople, setShowPeople] = useState(false);
  const drafted = !!email.status.draftCreatedAt;

  const rendered = useMemo(
    () =>
      renderQuestionEmailBody({
        batchLabel: email.batchLabel,
        questions: email.questions,
        senderName: sender.name,
        senderTitle: sender.title,
        logoUrl: typeof window === 'undefined' ? null : `${window.location.origin}${LOGO_PATH}`,
      }),
    [email, sender],
  );

  const mark = useMutation({
    mutationFn: (action: 'DRAFT_CREATED' | 'SENT' | 'CLEAR_DRAFT' | 'CLEAR_SENT') =>
      api.markQuestionEmail({ dayKey, groupKey: email.groupKey, batchKey: email.batchKey, action }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['question-emails', dayKey] }),
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : 'Could not save'),
  });

  const done = (ok: boolean, what: string): void => {
    if (ok) toast.success(`${what} copied`);
    else toast.error('Your browser blocked copying. Select the text and copy it by hand.');
  };

  /**
   * Open a Gmail "new message" with everything filled in, in the sender's own account.
   *
   * In test mode the message is addressed to the sender alone (no campus staff, no students) and
   * marked [TEST], and nothing is recorded. Live, it carries the real To, Cc and Bcc and records
   * that a draft was started. The window is opened first, straight from the click, so the browser
   * does not treat it as a blocked pop-up; the clipboard is filled right after.
   */
  const openInGmail = (): void => {
    const me = accountEmail.trim();
    const test = testMode;
    const to = test ? (me ? [me] : []) : email.to.map((p) => p.email);
    const cc = test ? [] : email.cc.map((p) => p.email);
    const bcc = test ? [] : email.bcc.map((p) => p.email);
    const body =
      (test ? `TEST MODE: this message goes only to you. The live email would go To ${email.to.length}, Cc ${email.cc.length}, Bcc ${email.bcc.length} people.\n\n` : '') +
      rendered.text;
    const link = buildGmailComposeUrl({
      accountEmail: me || null,
      to,
      cc,
      bcc,
      subject: test ? `[TEST] ${email.subject}` : email.subject,
      body,
    });

    const win = window.open(link.url, '_blank');
    if (!win) {
      toast.error('Your browser blocked the Gmail window. Allow pop-ups for this site, then click again.');
      return;
    }
    win.opener = null;

    if (!link.bccIncluded) {
      void copyPlain(listText(email.bcc)).then((ok) =>
        ok
          ? toast.warning('The student list is too long for a link, so Bcc is on your clipboard. Paste it into the Bcc field of the Gmail window.', { duration: 12000 })
          : toast.error('The student list is too long for a link and copying failed. Use "Copy Bcc" and paste it into Gmail.'),
      );
    } else {
      void copyRich(rendered.html, rendered.text).then((ok) =>
        toast.success(
          ok
            ? 'Gmail is opening. The formatted table is on your clipboard: select the message text in Gmail and paste to use it instead of the plain list.'
            : 'Gmail is opening.',
          { duration: 9000 },
        ),
      );
    }
    if (!test && !drafted) mark.mutate('DRAFT_CREATED');
  };

  const sent = !!email.status.sentMarkedAt;
  const questionTitles = email.questions.map((q) => q.title).join(' \u00B7 ');

  return (
    <div className="space-y-3 px-5 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold">
            Batch {email.batchLabel}
            <span className="ml-2 text-xs font-normal text-[var(--color-fg-muted)]">
              {email.campuses.map((c) => `${c.code} (${c.studentCount})`).join(' \u00B7 ')}
            </span>
          </p>
          <p className="mt-0.5 break-words text-xs text-[var(--color-fg-muted)]">{email.subject}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {sent ? (
            <Badge tone="success"><Check className="size-3" aria-hidden />Sent &middot; {email.status.sentMarkedBy} &middot; {formatWhen(email.status.sentMarkedAt)}</Badge>
          ) : drafted ? (
            <Badge tone="info">Draft by {email.status.draftCreatedBy} &middot; {formatWhen(email.status.draftCreatedAt)}</Badge>
          ) : (
            <Badge tone="neutral">Not sent</Badge>
          )}
        </div>
      </div>

      {email.blocked && (
        <div className="flex items-start gap-2 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span><b>Do not send.</b> {email.blockedReason}</span>
        </div>
      )}
      {email.warnings.map((w) => (
        <div key={w} className="rounded-md border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs text-amber-900">{w}</div>
      ))}

      <p className="text-xs text-[var(--color-fg-muted)]">
        <b className="text-[var(--color-fg)]">{email.questions.length} questions:</b> {questionTitles}
      </p>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Button variant="primary" onClick={openInGmail} disabled={email.blocked}>
          <ExternalLink className="size-3.5" aria-hidden /> {testMode ? 'Open in Gmail (test: to me only)' : 'Open in Gmail'}
        </Button>
        <Button onClick={async () => done(await copyRich(rendered.html, rendered.text), 'Email')} disabled={email.blocked}>
          <Copy className="size-3.5" aria-hidden /> Copy email
        </Button>
        <Button onClick={async () => done(await copyPlain(email.subject), 'Subject')}>Copy subject</Button>
        <Button onClick={async () => done(await copyPlain(listText(email.to)), 'To list')}>Copy To ({email.to.length})</Button>
        <Button onClick={async () => done(await copyPlain(listText(email.cc)), 'Cc list')}>Copy Cc ({email.cc.length})</Button>
        <Button onClick={async () => done(await copyPlain(listText(email.bcc)), 'Bcc list')}>Copy Bcc ({email.bcc.length})</Button>
        <span className="mx-1 h-5 w-px bg-[var(--color-border)]" aria-hidden />
        {!drafted ? (
          <Button onClick={() => mark.mutate('DRAFT_CREATED')} disabled={email.blocked || mark.isPending}>Mark draft created</Button>
        ) : (
          <Button variant="ghost" onClick={() => mark.mutate('CLEAR_DRAFT')} disabled={mark.isPending}>Clear draft mark</Button>
        )}
        {!sent ? (
          <Button onClick={() => mark.mutate('SENT')} disabled={email.blocked || mark.isPending}>
            <Send className="size-3.5" aria-hidden /> Mark as sent
          </Button>
        ) : (
          <Button variant="ghost" onClick={() => mark.mutate('CLEAR_SENT')} disabled={mark.isPending}>Undo sent</Button>
        )}
      </div>

      <div className="flex flex-wrap gap-4 text-xs">
        <button type="button" onClick={() => setShowPeople((v) => !v)} className="inline-flex items-center gap-1 text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]">
          {showPeople ? <ChevronDown className="size-3.5" aria-hidden /> : <ChevronRight className="size-3.5" aria-hidden />}
          Recipients: To {email.to.length} &middot; Cc {email.cc.length} &middot; Bcc {email.bcc.length}
        </button>
        <button type="button" onClick={() => setOpen((v) => !v)} className="inline-flex items-center gap-1 text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]">
          {open ? <ChevronDown className="size-3.5" aria-hidden /> : <ChevronRight className="size-3.5" aria-hidden />}
          Preview the email
        </button>
      </div>

      {showPeople && (
        <div className="grid gap-3 text-xs md:grid-cols-3">
          <PeopleList title="To" people={email.to} />
          <PeopleList title="Cc" people={email.cc} />
          <PeopleList title="Bcc (students)" people={email.bcc} />
        </div>
      )}

      {open && (
        <div className="rounded-md border border-[var(--color-border)] bg-white p-4 text-black">
          <p className="mb-2 text-[11px] text-gray-500">Subject: {email.subject}</p>
          {/* `rendered.html` is built from escaped values only (see renderQuestionEmailBody). */}
          <div dangerouslySetInnerHTML={{ __html: rendered.html }} />
        </div>
      )}
    </div>
  );
}

function PeopleList({ title, people }: { title: string; people: EmailPerson[] }) {
  return (
    <div>
      <p className="mb-1 font-medium text-[var(--color-fg)]">{title} ({people.length})</p>
      <div className="max-h-40 overflow-auto rounded-md border border-[var(--color-border)] bg-[var(--color-surface-sunken)] p-2 text-[var(--color-fg-muted)]">
        {people.length === 0 ? <span>None</span> : people.map((p) => <div key={p.email} className="truncate" title={p.email}>{p.name} &lt;{p.email}&gt;</div>)}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Admin: settings and who may send
// ---------------------------------------------------------------------------

const toLines = (people: EmailPerson[]): string => people.map((p) => (p.name && p.name !== p.email ? `${p.name} <${p.email}>` : p.email)).join('\n');

function fromLines(text: string): EmailPerson[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const m = /^(.*?)<\s*([^>]+?)\s*>\s*$/.exec(line);
      return m ? { name: m[1]!.trim(), email: m[2]! } : { name: '', email: line };
    });
}

function AdminPanel() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['question-email-settings'], queryFn: api.questionEmailSettings });
  const senders = useQuery({ queryKey: ['question-email-senders'], queryFn: api.questionEmailSenders });
  const [open, setOpen] = useState(false);

  return (
    <Card>
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-center justify-between px-5 py-4 text-left">
        <span>
          <span className="block text-sm font-semibold">Settings &amp; who can send (admin)</span>
          <span className="block text-xs text-[var(--color-fg-muted)]">Always-To and Cc people, the subject, the default sign-off, and who has the switch on.</span>
        </span>
        {open ? <ChevronDown className="size-4" aria-hidden /> : <ChevronRight className="size-4" aria-hidden />}
      </button>
      {open && (
        <div className="space-y-6 border-t border-[var(--color-border)] px-5 py-4">
          {settings.isLoading && <TableSkeleton rows={3} cols={2} />}
          {settings.error && <ErrorState error={settings.error} />}
          {settings.data && <SettingsForm config={settings.data} onSaved={() => void qc.invalidateQueries({ queryKey: ['question-emails'] })} />}
          {senders.data && (
            <SendersTable senders={senders.data} onChanged={() => { void qc.invalidateQueries({ queryKey: ['question-email-senders'] }); void qc.invalidateQueries({ queryKey: ['me'] }); }} />
          )}
        </div>
      )}
    </Card>
  );
}

function SettingsForm({ config, onSaved }: { config: QuestionEmailConfig; onSaved: () => void }) {
  const qc = useQueryClient();
  const [toAlways, setToAlways] = useState(toLines(config.toAlways));
  const [cc, setCc] = useState(toLines(config.cc));
  const [subject, setSubject] = useState(config.subjectTemplate);
  const [title, setTitle] = useState(config.defaultSignOffTitle);
  const [testMode, setTestMode] = useState(config.testMode);
  const save = useMutation({
    mutationFn: () => api.saveQuestionEmailSettings({ toAlways: fromLines(toAlways), cc: fromLines(cc), subjectTemplate: subject, defaultSignOffTitle: title, testMode }),
    onSuccess: () => { toast.success('Settings saved'); void qc.invalidateQueries({ queryKey: ['question-email-settings'] }); onSaved(); },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : 'Could not save'),
  });
  const field = 'mt-1 block w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] px-2 py-1.5 text-sm';
  return (
    <div className="space-y-3">
      <div className="grid gap-4 md:grid-cols-2">
        <label className="text-xs text-[var(--color-fg-muted)]">Always on the To line (one per line: Name &lt;email&gt;)
          <textarea className={field} rows={4} value={toAlways} onChange={(e) => setToAlways(e.target.value)} />
        </label>
        <label className="text-xs text-[var(--color-fg-muted)]">Always on the Cc line (one per line: Name &lt;email&gt;)
          <textarea className={field} rows={4} value={cc} onChange={(e) => setCc(e.target.value)} />
        </label>
      </div>
      <label className="block text-xs text-[var(--color-fg-muted)]">Subject. Use <code>{'{date}'}</code> (2 Dec 2026), <code>{'{dateShort}'}</code> (2/12/26) and <code>{'{batch}'}</code>.
        <input className={field} value={subject} onChange={(e) => setSubject(e.target.value)} />
      </label>
      <label className="block text-xs text-[var(--color-fg-muted)]">Default sign-off line (used when someone has not set their own)
        <input className={field} value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs ${testMode ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-[var(--color-border)] text-[var(--color-fg-muted)]'}`}>
        <input type="checkbox" className="mt-0.5" checked={testMode} onChange={(e) => setTestMode(e.target.checked)} />
        <span><b>Test mode.</b> While on, <b>Open in Gmail</b> addresses the message to the person clicking only (no campus staff, no students) and marks it [TEST]. Turn it off to go live: the real To, Cc and Bcc will then be filled in.</span>
      </label>
      <p className="text-xs text-[var(--color-fg-muted)]">The To line also always includes the mentors (campus manager and coding-hours reps) of the campuses that have students in that batch, taken from Admin.</p>
      <Button variant="primary" onClick={() => save.mutate()} loading={save.isPending}>Save settings</Button>
    </div>
  );
}

function SendersTable({ senders, onChanged }: { senders: { id: string; name: string; email: string; role: string; canSendEmails: boolean; emailSignOffTitle: string | null }[]; onChanged: () => void }) {
  const update = useMutation({
    mutationFn: (v: { id: string; canSendEmails?: boolean; emailSignOffTitle?: string | null }) => api.updateQuestionEmailSender(v.id, { canSendEmails: v.canSendEmails, emailSignOffTitle: v.emailSignOffTitle }),
    onSuccess: () => { toast.success('Saved'); onChanged(); },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : 'Could not save'),
  });
  return (
    <div>
      <p className="mb-2 text-sm font-semibold">Who can send</p>
      <div className="overflow-x-auto rounded-md border border-[var(--color-border)]">
        <table className="w-full text-xs">
          <thead className="bg-[var(--color-surface-sunken)] text-left text-[var(--color-fg-muted)]">
            <tr><th className="px-3 py-2">Person</th><th className="px-3 py-2">Role</th><th className="px-3 py-2">Can send emails</th><th className="px-3 py-2">Sign-off line</th></tr>
          </thead>
          <tbody>
            {senders.map((s) => (
              <tr key={s.id} className="border-t border-[var(--color-border)]">
                <td className="px-3 py-2"><div className="font-medium">{s.name}</div><div className="text-[var(--color-fg-muted)]">{s.email}</div></td>
                <td className="px-3 py-2">{s.role}</td>
                <td className="px-3 py-2">
                  {s.role === 'ADMIN' ? (
                    <span className="inline-flex items-center gap-1.5 text-[var(--color-fg-muted)]" title="Admins can always send question emails">
                      <input type="checkbox" checked disabled aria-label={`Can send emails: ${s.name} (always, admin)`} />
                      Always (admin)
                    </span>
                  ) : (
                    <input type="checkbox" checked={s.canSendEmails} disabled={update.isPending} onChange={(e) => update.mutate({ id: s.id, canSendEmails: e.target.checked })} aria-label={`Can send emails: ${s.name}`} />
                  )}
                </td>
                <td className="px-3 py-2">
                  <input
                    defaultValue={s.emailSignOffTitle ?? ''}
                    placeholder="(default)"
                    maxLength={120}
                    onBlur={(e) => { if ((e.target.value || null) !== (s.emailSignOffTitle || null)) update.mutate({ id: s.id, emailSignOffTitle: e.target.value || null }); }}
                    className="w-64 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] px-2 py-1"
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
