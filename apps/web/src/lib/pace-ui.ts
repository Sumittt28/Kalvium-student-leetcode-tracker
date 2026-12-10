import { PACE_STATUS_LABEL, PACE_TIER_LABEL } from '@dsa/shared';

import type { CodingHoursPace } from '@/lib/api';

/** One place for the pace colours, so the table badge and the student panel can never disagree. */
export const PACE_STYLES: Record<'REVIEW' | 'HIGH', { bg: string; text: string }> = {
  HIGH: { bg: 'bg-red-100', text: 'text-red-800' },
  REVIEW: { bg: 'bg-amber-100', text: 'text-amber-800' },
};

export const PACE_STATUS_STYLES: Record<CodingHoursPace['status'], string> = {
  OPEN: 'bg-gray-100 text-gray-700',
  REVIEWED: 'bg-blue-100 text-blue-800',
  CONFIRMED: 'bg-purple-100 text-purple-800',
  FALSE_POSITIVE: 'bg-green-100 text-green-800',
};

/** "Medium" from "MEDIUM". */
export const titleCase = (s: string): string => s.charAt(0) + s.slice(1).toLowerCase();

/** The hover text for a flag: what was seen, the fastest examples, any review, and that it is a prompt, not a verdict. */
export function paceTooltip(p: CodingHoursPace): string {
  const lines = [`${PACE_TIER_LABEL[p.tier]}: unusually fast accepts (as of ${p.dayKey}).`, ...p.reasons];
  for (const e of p.examples) {
    lines.push(
      `\u2022 ${titleCase(e.difficulty)} "${e.titleSlug}" accepted ${e.gapSeconds}s after the previous submission (${e.assigned ? 'assigned' : 'not assigned'}).`,
    );
  }
  if (p.status !== 'OPEN') {
    lines.push(
      `${PACE_STATUS_LABEL[p.status]}${p.reviewedByName ? ` by ${p.reviewedByName}` : ''}${p.reviewNote ? `: ${p.reviewNote}` : '.'}`,
    );
  }
  lines.push('A prompt for a conversation, not proof. It does not affect any score or band. Click to open the student.');
  return lines.join('\n');
}
