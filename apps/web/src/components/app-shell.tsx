'use client';

/**
 * Application chrome: sidebar navigation, theme toggle, sync button, command palette.
 *
 * The shell also owns the auth gate — an unauthenticated visitor is redirected here
 * rather than in every page, so a new page cannot accidentally ship unprotected.
 */

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTheme } from 'next-themes';
import { Command } from 'cmdk';
import { toast } from 'sonner';
import {
  BarChart3,
  BookOpen,
  Building2,
  CalendarDays,
  ClipboardCheck,
  GraduationCap,
  LayoutDashboard,
  ListChecks,
  Mail,
  Moon,
  RefreshCw,
  Search,
  Send,
  Settings,
  Sun,
  Trophy,
  Users,
  Video,
} from 'lucide-react';

import { api, tokenStore } from '@/lib/api';
import { cn, initials, timeAgo } from '@/lib/utils';
import { useCanEdit } from '@/lib/use-can-edit';
import { canPrepareQuestionEmails } from '@dsa/shared';

import { useCanSendEmails } from '@/lib/use-can-send-emails';
import { ForcePasswordChange } from './force-password-change';
import { Badge, Button } from './ui';

const NAV = [
  // Hidden - not needed for Coding Hours
  // { href: '/', label: 'Dashboard', icon: LayoutDashboard },
  { href: '/mentor', label: 'Mentor View', icon: ListChecks },
  // Hidden - not needed for Coding Hours
  // { href: '/leaderboard', label: 'Leaderboard', icon: Trophy },
  { href: '/students', label: 'Students', icon: Users },
  { href: '/assignments', label: 'Assignments', icon: CalendarDays },
  // The curated Group 1 / Group 2 curriculum, browsable by day. Reference data only: it
  // reads nothing about students and writes nothing — assignments are still made on the
  // Assignments page.
  { href: '/question-bank', label: 'Question Bank', icon: BookOpen },
  // Session recordings organized by cohort (belt level). All students in a cohort watch
  // the same sessions regardless of campus.
  { href: '/session-recordings', label: 'Session Recordings', icon: Video },
  // Hidden for now - not needed
  // { href: '/baseline-tests', label: 'Baseline Tests', icon: ClipboardCheck },
  { href: '/email-reports', label: 'Email Reports', icon: Mail },
  // The day's questions as ready-to-send emails (one per batch per cluster). Shown to every admin
  // and to anyone an admin has switched "can send emails" on for.
  { href: '/question-emails', label: 'Question Emails', icon: Send },
  // Hidden - not needed for Coding Hours
  // { href: '/analytics', label: 'Analytics', icon: BarChart3 },
  // Separate from Analytics: that page answers "how is the programme trending", this one
  // answers "which students at which campus need a conversation, and on what evidence".
  { href: '/campus-analysis', label: 'Campus Analysis', icon: Building2 },
  // Hidden for now - not needed
  // { href: '/infosys', label: 'Infosys Preparation', icon: GraduationCap },
  { href: '/admin', label: 'Admin', icon: Settings },
];

/** Pages only admins use. The campus team is view-only, so these are not shown to mentors. */
const ADMIN_ONLY_PAGES = new Set(['/admin', '/email-reports']);
/** Pages that need a per-person permission rather than a role. */
const SENDER_PAGES = new Set(['/question-emails']);
const navFor = (isAdmin: boolean, canSendEmails = false) =>
  NAV.filter(
    (item) =>
      (isAdmin || !ADMIN_ONLY_PAGES.has(item.href)) && (canSendEmails || !SENDER_PAGES.has(item.href)),
  );

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [checkedAuth, setCheckedAuth] = useState(false);

  // Auth gate. Runs client-side because tokens live in localStorage.
  useEffect(() => {
    if (!tokenStore.access) {
      router.replace('/login');
      return;
    }
    setCheckedAuth(true);
  }, [router]);

  // Command palette: Cmd/Ctrl-K, the shortcut every tool of this kind has.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'k' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
      if (event.key === 'Escape') setPaletteOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const { data: user } = useQuery({
    queryKey: ['me'],
    queryFn: api.me,
    enabled: checkedAuth,
  });

  // A student who lands here (a stale bookmark, a shared link) belongs in the student
  // portal, never the admin/mentor console — the backend already refuses every call this
  // shell would make, but redirecting immediately is a better experience than a page full
  // of 403s (§20).
  useEffect(() => {
    if (user?.role === 'STUDENT') router.replace('/student');
  }, [user, router]);

  const { data: latestSync } = useQuery({
    queryKey: ['sync', 'latest'],
    queryFn: api.latestSync,
    enabled: checkedAuth,
    // Keeps the "last synced" label and any running progress bar honest.
    refetchInterval: 15_000,
  });

  const canSync = user?.role === 'ADMIN' || user?.role === 'MENTOR';

  const syncMutation = useMutation({
    mutationFn: () => api.startSync({ mode: 'INCREMENTAL' }),
    onSuccess: (job) => {
      // The server never runs two full syncs at once: pressing Sync while one is running, or just after one
      // finished, returns that job. Say so, instead of claiming a new sync started.
      const finished = job.status !== 'QUEUED' && job.status !== 'RUNNING';
      const ageMs = Date.now() - new Date(job.createdAt).getTime();
      if (finished) {
        toast.info('Already up to date', { description: `The last sync finished ${timeAgo(job.finishedAt)}.` });
      } else if (ageMs > 20_000) {
        toast.info('A sync is already running', { description: `${job.progressPercent}% done. The page updates when it finishes.` });
      } else {
        toast.success('Sync started', { description: `Checking ${job.totalStudents} students against LeetCode.` });
      }
      void queryClient.invalidateQueries({ queryKey: ['sync'] });
    },
    onError: (error: Error) => toast.error('Could not start sync', { description: error.message }),
  });

  // The tool keeps its own data fresh while someone is looking at it: on opening, every 5 minutes, and
  // when a tab is brought back to the front, it asks the server to sync IF the data is older than 15
  // minutes and nothing is already running. The server decides (it never starts two), so any number of
  // open tabs and people cause at most one sync, and a mentor no longer has to remember to press Sync.
  const { mutate: ensureFresh } = useMutation({
    mutationFn: () => api.ensureFreshSync({ maxAgeMinutes: 15 }),
    onSuccess: (result) => {
      if (result.state !== 'FRESH') void queryClient.invalidateQueries({ queryKey: ['sync'] });
    },
  });
  useEffect(() => {
    if (!checkedAuth || !canSync) return;
    const run = () => {
      if (document.visibilityState === 'visible') ensureFresh();
    };
    run();
    const timer = setInterval(run, 5 * 60_000);
    document.addEventListener('visibilitychange', run);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', run);
    };
  }, [checkedAuth, canSync, ensureFresh]);

  // When a sync finishes, whoever started it, refresh what is on screen: the tables should show the new data
  // without a reload. Detected by the latest FINISHED sync changing, not by catching it in the "running" state,
  // so a sync that starts and ends between two checks still refreshes the page.
  const lastFinishedAt = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!latestSync || latestSync.status === 'RUNNING' || latestSync.status === 'QUEUED') return;
    if (lastFinishedAt.current === undefined) {
      lastFinishedAt.current = latestSync.finishedAt; // the first look is only a baseline
      return;
    }
    if (latestSync.finishedAt !== lastFinishedAt.current) {
      lastFinishedAt.current = latestSync.finishedAt;
      void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'sync' && q.queryKey[0] !== 'me' });
    }
  }, [latestSync, queryClient]);

  // Still on the password they were handed. The backend refuses every route but the one
  // that fixes that, so rendering the console would only paint a page whose every request
  // is about to 403.
  if (user?.mustChangePassword) return <ForcePasswordChange name={user.name} />;

  if (!checkedAuth || user?.role === 'STUDENT') {
    return (
      <div className="grid min-h-screen place-items-center">
        <div className="skeleton size-10 rounded-full" />
      </div>
    );
  }

  const isRunning =
    latestSync?.status === 'RUNNING' || latestSync?.status === 'QUEUED';

  return (
    <div className="flex min-h-screen">
      {/* Sidebar. Hidden on small screens; the top bar carries navigation there. */}
      <aside className="hidden w-60 shrink-0 border-r border-[var(--color-border)] bg-[var(--color-surface-raised)] lg:flex lg:flex-col">
        <div className="flex items-center gap-2 px-5 py-4">
          <img
            src="/kalvium-logo.png"
            alt="Kalvium"
            className="size-8 rounded-lg object-contain"
          />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">Coding Hours</p>
            <p className="truncate text-xs text-[var(--color-fg-subtle)]">Kalvium</p>
          </div>
        </div>

        <nav className="flex-1 space-y-0.5 px-3 py-2">
          {navFor(user?.role === 'ADMIN', canPrepareQuestionEmails(user)).map((item) => {
            const active = pathname === item.href;
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition',
                  active
                    ? 'bg-[var(--color-brand-soft)] text-[var(--color-brand)]'
                    : 'text-[var(--color-fg-muted)] hover:bg-[var(--color-surface-sunken)] hover:text-[var(--color-fg)]',
                )}
              >
                <Icon className="size-4 shrink-0" aria-hidden />
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="border-t border-[var(--color-border)] p-3">
          <div className="flex items-center gap-3 rounded-lg bg-[var(--color-surface-sunken)] px-3 py-2.5">
            <div className="grid size-9 shrink-0 place-items-center rounded-full bg-[var(--color-brand-soft)] text-xs font-semibold text-[var(--color-brand)]">
              {user ? initials(user.name) : '··'}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{user?.name ?? 'Loading…'}</p>
              <p className="truncate text-xs text-[var(--color-fg-muted)]">
                {user?.isSuperAdmin ? 'Super Admin' : user?.role === 'ADMIN' ? 'Admin' : user?.role ?? ''}
              </p>
            </div>
          </div>
          <Button
            variant="ghost"
            className="mt-2 w-full justify-center text-xs"
            onClick={() => {
              const refresh = tokenStore.refresh;
              if (refresh) void api.logout(refresh).catch(() => undefined);
              tokenStore.clear();
              queryClient.clear();
              router.replace('/login');
            }}
          >
            Sign out
          </Button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex items-center gap-3 border-b border-[var(--color-border)] bg-[var(--color-surface-raised)]/90 px-4 py-2.5 backdrop-blur">
          <button
            onClick={() => setPaletteOpen(true)}
            className="flex flex-1 items-center gap-2 rounded-lg border border-[var(--color-border)] px-3 py-1.5 text-sm text-[var(--color-fg-subtle)] transition hover:border-[var(--color-border-strong)] sm:max-w-sm"
          >
            <Search className="size-3.5" aria-hidden />
            <span className="flex-1 text-left">Search…</span>
            <kbd className="hidden rounded border border-[var(--color-border)] px-1.5 py-0.5 font-mono text-[10px] sm:inline">
              ⌘K
            </kbd>
          </button>

          <div className="ml-auto flex items-center gap-2">
            {latestSync ? (
              <span
                title={
                  isRunning
                    ? `A full sync is running: ${latestSync.processedStudents} of ${latestSync.totalStudents} students checked.`
                    : `Last full sync: ${latestSync.succeededStudents} of ${latestSync.totalStudents} students read` +
                      `${latestSync.failedStudents > 0 ? `, ${latestSync.failedStudents} could not be read (private or missing profiles)` : ''}` +
                      `, ${latestSync.newSubmissions} new submissions. The tool re-syncs by itself while it is open.`
                }
              >
                <Badge tone={isRunning ? 'info' : latestSync.failedStudents > 0 ? 'warning' : 'success'}>
                  {isRunning ? `Syncing ${latestSync.progressPercent}%` : `Synced ${timeAgo(latestSync.finishedAt)}`}
                </Badge>
              </span>
            ) : null}

            <Button
              variant="primary"
              onClick={() => syncMutation.mutate()}
              loading={syncMutation.isPending || isRunning}
            >
              <RefreshCw className="size-3.5" aria-hidden />
              <span className="hidden sm:inline">Sync</span>
            </Button>

            <ThemeToggle />
          </div>
        </header>

        <main className="min-w-0 flex-1 p-4 sm:p-6">{children}</main>
      </div>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </div>
  );
}

function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);

  // Rendering a theme-dependent icon before hydration causes a mismatch, so the
  // button renders a neutral placeholder until mounted.
  useEffect(() => setMounted(true), []);

  return (
    <Button
      variant="ghost"
      aria-label="Toggle theme"
      onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
    >
      {mounted && resolvedTheme === 'dark' ? (
        <Sun className="size-4" aria-hidden />
      ) : (
        <Moon className="size-4" aria-hidden />
      )}
    </Button>
  );
}

function CommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const canEdit = useCanEdit();
  const canSendEmails = useCanSendEmails();
  const router = useRouter();
  const [search, setSearch] = useState('');

  const { data: students } = useQuery({
    queryKey: ['students', 'palette', search],
    queryFn: () => api.students({ search, pageSize: 8 }),
    // Only search once the term is worth a round trip.
    enabled: open && search.length >= 2,
  });

  if (!open) return null;

  const go = (href: string): void => {
    onOpenChange(false);
    setSearch('');
    router.push(href);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 pt-[12vh] backdrop-blur-sm"
      onClick={() => onOpenChange(false)}
      role="presentation"
    >
      <Command
        className="w-full max-w-lg overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-raised)] shadow-2xl"
        onClick={(event) => event.stopPropagation()}
        shouldFilter={false}
        label="Command palette"
      >
        <Command.Input
          autoFocus
          value={search}
          onValueChange={setSearch}
          placeholder="Search students or jump to a page…"
          className="w-full border-b border-[var(--color-border)] bg-transparent px-4 py-3 text-sm outline-none placeholder:text-[var(--color-fg-subtle)]"
        />
        <Command.List className="max-h-80 overflow-y-auto p-2">
          <Command.Empty className="px-3 py-6 text-center text-sm text-[var(--color-fg-muted)]">
            {search.length >= 2 ? 'No matches found.' : 'Type at least two characters to search.'}
          </Command.Empty>

          <Command.Group
            heading="Pages"
            className="px-2 py-1 text-xs font-medium text-[var(--color-fg-subtle)]"
          >
            {navFor(canEdit, canSendEmails).filter((item) =>
              item.label.toLowerCase().includes(search.toLowerCase()),
            ).map((item) => (
              <Command.Item
                key={item.href}
                onSelect={() => go(item.href)}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-sm text-[var(--color-fg)] data-[selected=true]:bg-[var(--color-brand-soft)]"
              >
                <item.icon className="size-4" aria-hidden />
                {item.label}
              </Command.Item>
            ))}
          </Command.Group>

          {students && students.items.length > 0 ? (
            <Command.Group
              heading="Students"
              className="px-2 py-1 text-xs font-medium text-[var(--color-fg-subtle)]"
            >
              {students.items.map((student) => (
                <Command.Item
                  key={student.id}
                  onSelect={() => go(`/students/${student.id}`)}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-2 text-sm text-[var(--color-fg)] data-[selected=true]:bg-[var(--color-brand-soft)]"
                >
                  <span className="truncate">{student.name}</span>
                  <span className="shrink-0 text-xs text-[var(--color-fg-subtle)]">
                    {student.squadName ?? student.leetcodeUsername}
                  </span>
                </Command.Item>
              ))}
            </Command.Group>
          ) : null}
        </Command.List>
      </Command>
    </div>
  );
}
