'use client';

/**
 * Campus Analysis — Coding Hours Analytics Dashboard
 *
 * Three banners, one source of truth:
 *   1. Weekly Campus Overview (4 metric cards)
 *   2. Daily Assignment Performance (date-wise table)
 *   3. Student-wise Weekly Performance (student × date matrix with bands)
 *
 * All sections share the same underlying data from a single API call
 * (`/campus-analysis/coding-hours-overview`), so totals always reconcile.
 *
 * Definitions:
 *   Attempt Rate = Distinct questions attempted at least once / Total assigned × 100
 *   Solve Rate   = Distinct questions solved / Total assigned × 100
 *   Accuracy     = Solved / Attempted × 100 (conversion rate)
 *   Week         = Tuesday to Saturday (Coding Hours schedule)
 */

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Users, BookOpen, Target, CheckCircle, Search, AlertTriangle } from 'lucide-react';

import Link from 'next/link';
import { PACE_DEFINITION, PACE_RULES, PACE_STATUS_LABEL, PACE_TIER_LABEL, PRACTICE_COLUMN_DEFINITIONS } from '@dsa/shared';

import { api, type CodingHoursOverview } from '@/lib/api';
import { PACE_STYLES, paceTooltip } from '@/lib/pace-ui';
import {
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorState,
  Skeleton,
  StatTile,
  TableShell,
  Td,
  Th,
} from '@/components/ui';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const fmtPct = (v: number | null): string => (v === null ? '—' : `${v}%`);

const fmtDate = (iso: string): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
};

const BAND_STYLES: Record<string, { bg: string; text: string }> = {
  'On Track': { bg: 'bg-green-100', text: 'text-green-800' },
  'Struggling with Skill': { bg: 'bg-blue-100', text: 'text-blue-800' },
  'Building Momentum': { bg: 'bg-yellow-100', text: 'text-yellow-800' },
  'Low Engagement': { bg: 'bg-orange-100', text: 'text-orange-800' },
  'Not Participating': { bg: 'bg-red-100', text: 'text-red-800' },
  'Insufficient Data': { bg: 'bg-gray-100', text: 'text-gray-600' },
};

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

/** Tooltip text for a practice column, from the one shared definition (so it cannot drift from the legend). */
function practiceDefinition(term: string): string {
  const d = PRACTICE_COLUMN_DEFINITIONS.find((x) => x.term === term);
  return d ? `${d.rule}. ${d.description}` : term;
}

/** "Total 23 = 8 solved on the day + 4 other day + 11 others." — the identity, spelled out per student. */
function practiceBreakdown(p: { solvedAll: number; solvedAssigned: number; ownPractice: number; solvedOnDay?: number; solvedOtherDay?: number }): string {
  if (typeof p.solvedOnDay !== 'number' || typeof p.solvedOtherDay !== 'number') {
    return `Total ${p.solvedAll}: ${p.solvedAssigned} assigned, ${p.ownPractice} others.`;
  }
  return `Total ${p.solvedAll} = ${p.solvedOnDay} assigned solved on the day + ${p.solvedOtherDay} assigned solved on another day + ${p.ownPractice} others. Total \u2212 Others = ${p.solvedAssigned} assigned problems solved.`;
}

export default function CampusAnalysisPage() {
  const [campusId, setCampusId] = useState('');
  const [startDate, setStartDate] = useState('2026-10-13');
  const [endDate, setEndDate] = useState('2026-10-17');
  const [studentSearch, setStudentSearch] = useState('');
  const [bandFilter, setBandFilter] = useState('ALL');
  const [paceFilter, setPaceFilter] = useState<'ALL' | 'REVIEW' | 'HIGH'>('ALL');

  // Validation
  const dateError = startDate && endDate && startDate > endDate
    ? 'Start date cannot be after end date.'
    : null;

  // Load campuses for the picker
  const campuses = useQuery({
    queryKey: ['campuses', 'coding-hours-activity'],
    queryFn: () => api.campuses(true),
  });

  // Auto-select first campus once loaded
  const effectiveCampusId = campusId || campuses.data?.[0]?.id || '';

  // Main data query
  const overview = useQuery({
    queryKey: ['coding-hours-overview', effectiveCampusId, startDate, endDate],
    queryFn: () =>
      api.codingHoursOverview({
        campusId: effectiveCampusId,
        from: startDate || undefined,
        to: endDate || undefined,
      }),
    enabled: !!effectiveCampusId && !dateError,
  });

  const data = overview.data;

  // Derive available bands for filter
  const availableBands = useMemo(() => {
    if (!data) return [];
    const set = new Set(data.students.map((s) => s.band));
    return [...set].sort();
  }, [data]);

  // Filtered students
  const filteredStudents = useMemo(() => {
    if (!data) return [];
    return data.students.filter((s) => {
      if (bandFilter !== 'ALL' && s.band !== bandFilter) return false;
      if (paceFilter !== 'ALL' && s.pace?.tier !== paceFilter) return false;
      if (studentSearch) {
        const q = studentSearch.toLowerCase();
        if (!s.name.toLowerCase().includes(q) && !s.email.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [data, bandFilter, paceFilter, studentSearch]);

  // Band summary counts
  const bandCounts = useMemo(() => {
    if (!data) return {};
    const counts: Record<string, number> = {};
    for (const s of data.students) {
      counts[s.band] = (counts[s.band] ?? 0) + 1;
    }
    return counts;
  }, [data]);

  // Pace flag counts (mentors and admins only; empty when the API does not send them)
  const paceCounts = useMemo(() => {
    const counts = { REVIEW: 0, HIGH: 0 };
    for (const s of data?.students ?? []) if (s.pace) counts[s.pace.tier] += 1;
    return counts;
  }, [data]);

  // Quick-select presets
  const applyPreset = (label: string) => {
    const today = new Date();
    // Local calendar date (not toISOString, which is UTC and would give yesterday before 05:30 IST).
    const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const shift = (d: Date, n: number) => { const r = new Date(d); r.setDate(r.getDate() + n); return r; };
    switch (label) {
      case 'last5': setStartDate(fmt(shift(today, -4))); setEndDate(fmt(today)); break;
      case 'last7': setStartDate(fmt(shift(today, -6))); setEndDate(fmt(today)); break;
      case 'week1': setStartDate('2026-10-13'); setEndDate('2026-10-17'); break;
      case 'week2': setStartDate('2026-10-19'); setEndDate('2026-10-24'); break;
    }
  };

  return (
    <div className="space-y-8">
      {/* ----------------------------------------------------------------- */}
      {/* Filters                                                           */}
      {/* ----------------------------------------------------------------- */}
      <div>
        <h1 className="text-lg font-semibold tracking-tight">Campus Analysis</h1>
        <p className="mt-1 text-xs text-[var(--color-fg-muted)]">
          Attempt Rate = distinct questions attempted at least once / assigned × 100.
          Solve Rate = questions solved / assigned × 100.
        </p>

        <div className="mt-4 flex flex-wrap items-end gap-3">
          <label className="text-xs text-[var(--color-fg-muted)]">
            Campus
            <select
              value={effectiveCampusId}
              onChange={(e) => setCampusId(e.target.value)}
              className="mt-1 block rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] px-2 py-1.5 text-sm"
            >
              {(campuses.data ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.code})
                </option>
              ))}
            </select>
          </label>

          <label className="text-xs text-[var(--color-fg-muted)]">
            Start Date
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="mt-1 block rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] px-2 py-1.5 text-sm"
            />
          </label>

          <label className="text-xs text-[var(--color-fg-muted)]">
            End Date
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="mt-1 block rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] px-2 py-1.5 text-sm"
            />
          </label>

          {/* Quick presets */}
          <div className="flex items-center gap-1">
            <button onClick={() => applyPreset('week1')} className="rounded border border-[var(--color-border)] px-2 py-1.5 text-xs hover:bg-[var(--color-surface-sunken)]">
              13–17 Oct
            </button>
            <button onClick={() => applyPreset('week2')} className="rounded border border-[var(--color-border)] px-2 py-1.5 text-xs hover:bg-[var(--color-surface-sunken)]">
              19–24 Oct
            </button>
            <button onClick={() => applyPreset('last5')} className="rounded border border-[var(--color-border)] px-2 py-1.5 text-xs hover:bg-[var(--color-surface-sunken)]">
              Last 5 days
            </button>
            <button onClick={() => applyPreset('last7')} className="rounded border border-[var(--color-border)] px-2 py-1.5 text-xs hover:bg-[var(--color-surface-sunken)]">
              Last 7 days
            </button>
          </div>
        </div>

        {/* Validation error */}
        {dateError && (
          <div className="mt-3 flex items-center gap-2 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700">
            <AlertTriangle className="h-4 w-4 flex-shrink-0" />
            {dateError}
          </div>
        )}

        {/* Active range indicator */}
        {data && !dateError && (
          <div className="mt-3 text-sm font-medium">
            Analysis Period: <span className="text-[var(--color-fg-muted)]">{data.range.label}</span>
            <span className="ml-2 text-xs text-[var(--color-fg-subtle)]">
              ({data.dailyBreakdown.length} day{data.dailyBreakdown.length !== 1 ? 's' : ''})
            </span>
          </div>
        )}
      </div>

      {/* Loading / Error */}
      {overview.isLoading && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-24" />)}
          </div>
          <Skeleton className="h-64" />
        </div>
      )}
      {overview.error && <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />}

      {data && (
        <>
          {/* --------------------------------------------------------------- */}
          {/* Banner 1: Weekly Campus Overview                                 */}
          {/* --------------------------------------------------------------- */}
          <section>
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-[var(--color-fg-muted)]">
              Weekly Campus Overview
            </h2>
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
              <StatTile
                label="Total Students"
                value={data.summary.totalStudents}
                hint={`Active students at ${data.campus.code}`}
                tone="info"
                icon={<Users className="h-4 w-4" />}
              />
              <StatTile
                label="Qs Assigned / Student"
                value={data.summary.questionsPerStudent}
                hint={`${data.summary.totalAssigned} total assigned opportunities`}
                tone="neutral"
                icon={<BookOpen className="h-4 w-4" />}
              />
              <StatTile
                label="Attempt Rate"
                value={fmtPct(data.summary.attemptRate)}
                hint={`${data.summary.totalAttempted} of ${data.summary.totalAssigned} question slots attempted`}
                tone={
                  data.summary.attemptRate === null
                    ? 'neutral'
                    : data.summary.attemptRate >= 50
                      ? 'success'
                      : data.summary.attemptRate >= 25
                        ? 'warning'
                        : 'danger'
                }
                icon={<Target className="h-4 w-4" />}
              />
              <StatTile
                label="Solve Rate"
                value={fmtPct(data.summary.solveRate)}
                hint={`${data.summary.totalSolved} of ${data.summary.totalAssigned} question slots solved`}
                tone={
                  data.summary.solveRate === null
                    ? 'neutral'
                    : data.summary.solveRate >= 50
                      ? 'success'
                      : data.summary.solveRate >= 25
                        ? 'warning'
                        : 'danger'
                }
                icon={<CheckCircle className="h-4 w-4" />}
              />
            </div>
          </section>

          {/* --------------------------------------------------------------- */}
          {/* Banner 2: Daily Assignment Performance                           */}
          {/* --------------------------------------------------------------- */}
          <section>
            <Card>
              <CardHeader
                title="Daily Assignment Performance"
                description="Date-wise breakdown of assignments, attempts, and solves for the selected week."
              />
              <div className="px-5 pb-4">
                {data.dailyBreakdown.every((d) => d.totalAssigned === 0) ? (
                  <EmptyState title="No assignments" description="No questions were assigned in the selected dates." />
                ) : (
                  <TableShell>
                    <thead>
                      <tr>
                        <Th>Date</Th>
                        <Th className="text-right">Qs / Student</Th>
                        <Th className="text-right">Total Assigned</Th>
                        <Th className="text-right">Total Attempted</Th>
                        <Th className="text-right">Attempt Rate</Th>
                        <Th className="text-right">Total Solved</Th>
                        <Th className="text-right">Solve Rate</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.dailyBreakdown.map((day) => (
                        <tr key={day.date} className={day.totalAssigned === 0 ? 'opacity-40' : ''}>
                          <Td className="whitespace-nowrap font-medium">{fmtDate(day.date)}</Td>
                          <Td className="text-right tabular-nums">{day.questionsPerStudent || '—'}</Td>
                          <Td className="text-right tabular-nums">{day.totalAssigned || '—'}</Td>
                          <Td className="text-right tabular-nums">{day.totalAssigned > 0 ? day.totalAttempted : '—'}</Td>
                          <Td className="text-right tabular-nums">
                            <span className={
                              day.attemptRate === null ? '' :
                              day.attemptRate >= 50 ? 'text-green-600' :
                              day.attemptRate >= 25 ? 'text-yellow-600' : 'text-red-600'
                            }>
                              {fmtPct(day.attemptRate)}
                            </span>
                          </Td>
                          <Td className="text-right tabular-nums">{day.totalAssigned > 0 ? day.totalSolved : '—'}</Td>
                          <Td className="text-right tabular-nums">
                            <span className={
                              day.solveRate === null ? '' :
                              day.solveRate >= 50 ? 'text-green-600' :
                              day.solveRate >= 25 ? 'text-yellow-600' : 'text-red-600'
                            }>
                              {fmtPct(day.solveRate)}
                            </span>
                          </Td>
                        </tr>
                      ))}
                      {/* Totals row */}
                      <tr className="border-t-2 border-[var(--color-border)] font-semibold">
                        <Td>Week Total</Td>
                        <Td className="text-right tabular-nums">{data.summary.questionsPerStudent}</Td>
                        <Td className="text-right tabular-nums">{data.summary.totalAssigned}</Td>
                        <Td className="text-right tabular-nums">{data.summary.totalAttempted}</Td>
                        <Td className="text-right tabular-nums">{fmtPct(data.summary.attemptRate)}</Td>
                        <Td className="text-right tabular-nums">{data.summary.totalSolved}</Td>
                        <Td className="text-right tabular-nums">{fmtPct(data.summary.solveRate)}</Td>
                      </tr>
                    </tbody>
                  </TableShell>
                )}
              </div>
            </Card>
          </section>

          {/* --------------------------------------------------------------- */}
          {/* Banner 3: Student-wise Weekly Performance                        */}
          {/* --------------------------------------------------------------- */}
          <section>
            <Card>
              <CardHeader
                title="Student-wise Weekly Performance"
                description="Each student's daily assignments, attempts, solves, and overall performance band. Bands combine attempt rate (showing up) and solve rate (succeeding). The Solved (selected dates) columns show every problem a student solved on LeetCode in the dates selected above, and how many were beyond the assigned set."
              />
              <div className="px-5 pb-4">
                {/* Band summary pills */}
                <div className="mb-3 flex flex-wrap gap-2">
                  {Object.entries(bandCounts).sort(([a], [b]) => a.localeCompare(b)).map(([band, count]) => {
                    const style = BAND_STYLES[band] ?? BAND_STYLES['Insufficient Data'];
                    return (
                      <button
                        key={band}
                        onClick={() => setBandFilter(bandFilter === band ? 'ALL' : band)}
                        className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-opacity ${style.bg} ${style.text} ${
                          bandFilter !== 'ALL' && bandFilter !== band ? 'opacity-40' : ''
                        }`}
                      >
                        {band} <span className="font-bold">{count}</span>
                      </button>
                    );
                  })}
                  {data.pace && (['HIGH', 'REVIEW'] as const).map((tier) => (
                    <button
                      key={tier}
                      onClick={() => setPaceFilter(paceFilter === tier ? 'ALL' : tier)}
                      title={PACE_DEFINITION}
                      className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ring-1 ring-inset ring-current/20 transition-opacity ${PACE_STYLES[tier].bg} ${PACE_STYLES[tier].text} ${
                        paceFilter !== 'ALL' && paceFilter !== tier ? 'opacity-40' : ''
                      }`}
                    >
                      Pace: {PACE_TIER_LABEL[tier]} <span className="font-bold">{paceCounts[tier]}</span>
                    </button>
                  ))}
                  {(bandFilter !== 'ALL' || paceFilter !== 'ALL') && (
                    <button
                      onClick={() => { setBandFilter('ALL'); setPaceFilter('ALL'); }}
                      className="text-xs text-[var(--color-fg-muted)] underline"
                    >
                      Clear filter
                    </button>
                  )}
                </div>

                {/* Pace legend — what the flag is, and is not */}
                {data.pace && (
                  <details className="mb-4 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-sunken)] px-3 py-2">
                    <summary className="cursor-pointer text-xs font-medium text-[var(--color-fg-muted)]">
                      What does the Pace flag mean?
                    </summary>
                    <div className="mt-3 space-y-2 text-xs text-[var(--color-fg-muted)]">
                      <p>{PACE_DEFINITION}</p>
                      <p>
                        <span className={`mr-1 inline-block rounded-full px-2 py-0.5 text-[10px] font-medium ${PACE_STYLES.REVIEW.bg} ${PACE_STYLES.REVIEW.text}`}>Review</span>
                        At least {Math.round(PACE_RULES.reviewFastShare * 100)}% of a student&apos;s first-try accepts (minimum {PACE_RULES.minFirstTryAccepts}) came faster than
                        {' '}{PACE_RULES.fastGapSeconds.EASY}s Easy / {PACE_RULES.fastGapSeconds.MEDIUM}s Medium / {PACE_RULES.fastGapSeconds.HARD}s Hard after the previous submission,
                        {' '}and {PACE_RULES.burstCount}+ Medium/Hard problems were accepted within {PACE_RULES.burstWindowSeconds / 60} minutes.
                      </p>
                      <p>
                        <span className={`mr-1 inline-block rounded-full px-2 py-0.5 text-[10px] font-medium ${PACE_STYLES.HIGH.bg} ${PACE_STYLES.HIGH.text}`}>High</span>
                        Review, and also accepted the same problem within {PACE_RULES.clusterWindowSeconds / 60} minutes of {PACE_RULES.clusterSize - 1}+ classmates, at least {PACE_RULES.highMinClusters} times.
                      </p>
                      <p>
                        Click a badge to open the student: there you see the evidence and can record <em>Reviewed</em>, <em>False positive</em> or <em>Confirmed</em>.
                        A \u2713 means a mentor has already looked. A false positive is hidden here (it stays on the student&apos;s page).
                      </p>
                      <p>
                        Covers assigned and non-assigned problems over the last {PACE_RULES.windowDays} days.
                        {data.pace.asOf ? ` Latest computed for ${data.pace.asOf}.` : ' Not computed yet.'}
                        {' '}Only mentors and admins can see this column.
                      </p>
                    </div>
                  </details>
                )}

                {/* Band legend — what each band means */}
                <details className="mb-4 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-sunken)] px-3 py-2">
                  <summary className="cursor-pointer text-xs font-medium text-[var(--color-fg-muted)]">
                    What do these bands mean?
                  </summary>
                  <div className="mt-3 space-y-2">
                    {data.bandDefinitions.map((def) => {
                      const style = BAND_STYLES[def.band] ?? BAND_STYLES['Insufficient Data'];
                      return (
                        <div key={def.band} className="flex items-start gap-2">
                          <span className={`mt-0.5 inline-block flex-shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${style.bg} ${style.text}`}>
                            {def.band}
                          </span>
                          <div className="text-xs text-[var(--color-fg-muted)]">
                            <span className="font-medium text-[var(--color-fg)]">{def.rule}.</span>{' '}
                            {def.description}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </details>

                {/* Legend for the "Solved (selected dates)" columns (Total / Other day / Others). Open by default. */}
                {data.practice && (
                  <details open className="mb-4 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-sunken)] px-3 py-2">
                    <summary className="cursor-pointer text-xs font-medium text-[var(--color-fg-muted)]">
                      What do the Solved (selected dates) columns mean?
                    </summary>
                    <div className="mt-3 space-y-2">
                      {PRACTICE_COLUMN_DEFINITIONS.map((def) => (
                        <div key={def.term} className="flex items-start gap-2">
                          <span
                            className={`mt-0.5 inline-block min-w-[3.25rem] flex-shrink-0 rounded-full px-2 py-0.5 text-center text-[10px] font-medium ${
                              def.term === 'Others' ? 'bg-blue-100 text-blue-800' : 'bg-gray-100 text-gray-700'
                            }`}
                          >
                            {def.term}
                          </span>
                          <div className="text-xs text-[var(--color-fg-muted)]">
                            <span className="font-medium text-[var(--color-fg)]">{def.rule}.</span>{' '}
                            {def.description}
                          </div>
                        </div>
                      ))}
                    </div>
                  </details>
                )}

                {/* Search */}
                <div className="relative mb-4 max-w-xs">
                  <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-[var(--color-fg-muted)]" />
                  <input
                    type="text"
                    value={studentSearch}
                    onChange={(e) => setStudentSearch(e.target.value)}
                    placeholder="Search by name or email…"
                    className="w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] py-2 pl-8 pr-3 text-sm"
                  />
                </div>

                {filteredStudents.length === 0 ? (
                  <EmptyState
                    title="No students match"
                    description={studentSearch || bandFilter !== 'ALL' ? 'Try adjusting your filters.' : 'No students found for this campus.'}
                  />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-sm">
                      <thead>
                        {/* Level 1: Date groups */}
                        <tr>
                          <th
                            className="sticky left-0 z-30 w-[220px] min-w-[220px] max-w-[220px] border-b border-r border-[var(--color-border)] bg-[var(--color-surface-raised)] px-3 py-2 text-left text-xs font-semibold"
                            rowSpan={2}
                          >
                            Student
                          </th>
                          {data.dailyBreakdown.map((day) => (
                            <th
                              key={day.date}
                              colSpan={3}
                              className="border-b border-[var(--color-border)] bg-[var(--color-surface-raised)] px-1 py-1.5 text-center text-xs font-semibold"
                            >
                              {fmtDate(day.date)}
                            </th>
                          ))}
                          <th
                            colSpan={4}
                            className="border-b border-l border-[var(--color-border)] bg-[var(--color-surface-raised)] px-1 py-1.5 text-center text-xs font-semibold"
                          >
                            Weekly
                          </th>
                          {data.practice && (
                            <th
                              colSpan={3}
                              className="whitespace-nowrap border-b border-l border-[var(--color-border)] bg-[var(--color-surface-raised)] px-1 py-1.5 text-center text-xs font-semibold"
                              title={`Solved in the selected dates: ${data.practice.from} to ${data.practice.to}, the same dates as the Weekly columns. Total = different problems solved. Total = Solved (on the day) + Other day + Others. Total \u2212 Others = assigned problems solved on any day.`}
                            >
                              Solved (selected dates)
                            </th>
                          )}
                          {data.pace && (
                            <th
                              className="whitespace-nowrap border-b border-l border-[var(--color-border)] bg-[var(--color-surface-raised)] px-3 py-1.5 text-center text-xs font-semibold"
                              rowSpan={2}
                              title={PACE_DEFINITION}
                            >
                              Pace
                            </th>
                          )}
                          <th
                            className="sticky right-0 z-30 w-[160px] min-w-[160px] max-w-[160px] border-b border-l border-[var(--color-border)] bg-[var(--color-surface-raised)] px-3 py-1.5 text-left text-xs font-semibold"
                            rowSpan={2}
                          >
                            Band
                          </th>
                        </tr>
                        {/* Level 2: Sub-columns */}
                        <tr>
                          {data.dailyBreakdown.map((day) => (
                            <React.Fragment key={`sub-${day.date}`}>
                              <th className="border-b border-[var(--color-border)] bg-[var(--color-surface-sunken)] px-1.5 py-1 text-center text-[10px] font-medium text-[var(--color-fg-muted)]">
                                Asgn
                              </th>
                              <th className="border-b border-[var(--color-border)] bg-[var(--color-surface-sunken)] px-1.5 py-1 text-center text-[10px] font-medium text-[var(--color-fg-muted)]">
                                Att
                              </th>
                              <th className="border-b border-[var(--color-border)] bg-[var(--color-surface-sunken)] px-1.5 py-1 text-center text-[10px] font-medium text-[var(--color-fg-muted)]">
                                Solv
                              </th>
                            </React.Fragment>
                          ))}
                          <th className="border-b border-l border-[var(--color-border)] bg-[var(--color-surface-sunken)] px-1.5 py-1 text-center text-[10px] font-medium text-[var(--color-fg-muted)]">
                            Att%
                          </th>
                          <th className="border-b border-[var(--color-border)] bg-[var(--color-surface-sunken)] px-1.5 py-1 text-center text-[10px] font-medium text-[var(--color-fg-muted)]">
                            Solv%
                          </th>
                          <th className="border-b border-[var(--color-border)] bg-[var(--color-surface-sunken)] px-1.5 py-1 text-center text-[10px] font-medium text-[var(--color-fg-muted)]">
                            Acc%
                          </th>
                          <th className="border-b border-[var(--color-border)] bg-[var(--color-surface-sunken)] px-1.5 py-1 text-center text-[10px] font-medium text-[var(--color-fg-muted)]">
                            Solved
                          </th>
                          {data.practice && (
                            <>
                              <th
                                className="border-b border-l border-[var(--color-border)] bg-[var(--color-surface-sunken)] px-1.5 py-1 text-center text-[10px] font-medium text-[var(--color-fg-muted)]"
                                title={practiceDefinition('Total')}
                              >
                                Total
                              </th>
                              <th
                                className="whitespace-nowrap border-b border-[var(--color-border)] bg-[var(--color-surface-sunken)] px-1.5 py-1 text-center text-[10px] font-medium text-[var(--color-fg-muted)]"
                                title={practiceDefinition('Other day')}
                              >
                                Other day
                              </th>
                              <th
                                className="border-b border-[var(--color-border)] bg-[var(--color-surface-sunken)] px-1.5 py-1 text-center text-[10px] font-medium text-[var(--color-fg-muted)]"
                                title={practiceDefinition('Others')}
                              >
                                Others
                              </th>
                            </>
                          )}
                        </tr>
                      </thead>
                      <tbody>
                        {filteredStudents.map((s) => {
                          const style = BAND_STYLES[s.band] ?? BAND_STYLES['Insufficient Data'];
                          return (
                            <tr key={s.studentId} className="group hover:bg-[var(--color-surface-sunken)]">
                              {/* Sticky student column */}
                              <td className="sticky left-0 z-20 w-[220px] min-w-[220px] max-w-[220px] border-r border-[var(--color-border)] bg-[var(--color-surface-raised)] px-3 py-2 text-xs group-hover:bg-[var(--color-surface-sunken)]">
                                <div className="truncate font-medium">
                                  {/* Mentors and admins (the only ones sent `pace`) can open the student's submission timeline. */}
                                  {data.pace ? (
                                    <Link href={`/students/${s.studentId}#timeline`} className="hover:underline" title="Open this student's submission timeline">
                                      {s.name}
                                    </Link>
                                  ) : (
                                    s.name
                                  )}
                                </div>
                                {s.email !== s.name && (
                                  <div className="truncate text-[10px] text-[var(--color-fg-muted)]">{s.email}</div>
                                )}
                              </td>
                              {/* Daily cells */}
                              {s.days.map((day) => (
                                <React.Fragment key={day.date}>
                                  <td className="px-1.5 py-2 text-center tabular-nums text-xs">
                                    {day.assigned || <span className="text-[var(--color-fg-muted)]">—</span>}
                                  </td>
                                  <td className={`px-1.5 py-2 text-center tabular-nums text-xs ${
                                    day.assigned > 0 && day.attempted === 0 ? 'text-red-500' : ''
                                  }`}>
                                    {day.assigned > 0 ? (
                                      data.pace && day.attempted > 0 ? (
                                        <Link
                                          href={`/students/${s.studentId}?day=${day.date}#timeline`}
                                          className="underline decoration-dotted underline-offset-2"
                                          title={`Open ${s.name}'s submissions on ${day.date}, with the time between each`}
                                        >
                                          {day.attempted}
                                        </Link>
                                      ) : (
                                        day.attempted
                                      )
                                    ) : (
                                      <span className="text-[var(--color-fg-muted)]">—</span>
                                    )}
                                  </td>
                                  <td className={`px-1.5 py-2 text-center tabular-nums text-xs ${
                                    day.solved === day.assigned && day.assigned > 0
                                      ? 'text-green-600 font-semibold'
                                      : day.solved > 0
                                        ? 'text-yellow-600'
                                        : ''
                                  }`}>
                                    {day.assigned > 0 ? day.solved : <span className="text-[var(--color-fg-muted)]">—</span>}
                                  </td>
                                </React.Fragment>
                              ))}
                              {/* Weekly aggregates */}
                              <td className="border-l border-[var(--color-border)] px-1.5 py-2 text-center tabular-nums text-xs font-medium">
                                {fmtPct(s.weekly.attemptRate)}
                              </td>
                              <td className="px-1.5 py-2 text-center tabular-nums text-xs font-medium">
                                {fmtPct(s.weekly.solveRate)}
                              </td>
                              <td className="px-1.5 py-2 text-center tabular-nums text-xs font-medium">
                                {fmtPct(s.weekly.accuracy)}
                              </td>
                              <td className="px-1.5 py-2 text-center tabular-nums text-xs font-medium">
                                {s.weekly.solved}/{s.weekly.assigned}
                              </td>
                              {data.practice && (
                                <>
                                  <td
                                    className="border-l border-[var(--color-border)] px-1.5 py-2 text-center tabular-nums text-xs font-medium"
                                    title={s.practice ? practiceBreakdown(s.practice) : 'LeetCode data could not be read, so this is unknown (not zero).'}
                                  >
                                    {s.practice ? s.practice.solvedAll : <span className="text-[var(--color-fg-muted)]">—</span>}
                                  </td>
                                  <td
                                    className={`px-1.5 py-2 text-center tabular-nums text-xs ${typeof s.practice?.solvedOtherDay === 'number' && s.practice.solvedOtherDay > 0 ? 'font-semibold text-amber-600' : 'font-medium'}`}
                                    title={s.practice ? practiceBreakdown(s.practice) : 'LeetCode data could not be read, so this is unknown (not zero).'}
                                  >
                                    {s.practice && typeof s.practice.solvedOtherDay === 'number' ? s.practice.solvedOtherDay : <span className="text-[var(--color-fg-muted)]">—</span>}
                                  </td>
                                  <td className={`px-1.5 py-2 text-center tabular-nums text-xs ${s.practice && s.practice.ownPractice > 0 ? 'font-semibold text-blue-600' : 'font-medium'}`}>
                                    {s.practice ? s.practice.ownPractice : <span className="text-[var(--color-fg-muted)]">—</span>}
                                  </td>
                                </>
                              )}
                              {/* Pace flag: mentors and admins only, absent when the API does not send it */}
                              {data.pace && (
                                <td className="border-l border-[var(--color-border)] px-2 py-2 text-center">
                                  {s.pace ? (
                                    <Link
                                      href={`/students/${s.studentId}#pace`}
                                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium hover:opacity-80 ${PACE_STYLES[s.pace.tier].bg} ${PACE_STYLES[s.pace.tier].text}`}
                                      title={paceTooltip(s.pace)}
                                    >
                                      {PACE_TIER_LABEL[s.pace.tier]}
                                      {s.pace.status !== 'OPEN' ? <span aria-label={PACE_STATUS_LABEL[s.pace.status]}>{'\u2713'}</span> : null}
                                    </Link>
                                  ) : (
                                    <span className="text-xs text-[var(--color-fg-muted)]">—</span>
                                  )}
                                </td>
                              )}
                              {/* Sticky band column */}
                              <td className="sticky right-0 z-20 w-[160px] min-w-[160px] max-w-[160px] border-l border-[var(--color-border)] bg-[var(--color-surface-raised)] px-2 py-2 group-hover:bg-[var(--color-surface-sunken)]">
                                <span
                                  className={`inline-block max-w-[144px] truncate rounded-full px-2 py-0.5 text-[10px] font-medium ${style.bg} ${style.text}`}
                                  title={s.bandReason}
                                >
                                  {s.band}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </Card>
          </section>
        </>
      )}
    </div>
  );
}

// React is needed for the Fragment usage in the multi-level header
import React from 'react';
