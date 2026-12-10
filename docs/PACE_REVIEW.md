# Pace review

A mentor-facing flag for **unusually fast accepted submissions**: a prompt to look at how a student is
working, not a verdict. Shown in **Campus Analysis → Student-wise Weekly Performance**, in a **Pace**
column next to **Band**.

## What it is, and what it is not

- **Informational only.** It never feeds a score, band, attempt/solve rate, streak or leaderboard.
  There is a test that the Campus Analysis figures are identical with and without flags.
- **Mentors and admins only.** A read-only viewer receives no pace field at all (not hidden by the
  browser: the API does not send it). Students never see it.
- **Not proof.** The tool sees *when* each submission was made, its result and the problem. It does not
  see the code, the runtime, or when the student opened the problem. A short gap is an upper bound on
  thinking time: a student may have solved the problem earlier in an IDE and pasted it in. Every
  message says "unusually fast, please review", never "copied".

## The rule (one place: `packages/shared/src/domain/pace.ts`, `PACE_RULES`)

Counted: a student's **first accepted submission of a problem they had never solved**. Re-submitting
something already solved is ignored. "First-ever" is judged against the student's whole mirrored
history, not just the window.

| Signal | Definition |
|---|---|
| **Fast first-try accept** | Accepted on the first submission of a problem, sooner after the student's previous submission than: 60 s Easy, 120 s Medium, 240 s Hard. |
| **Fast share** | Fast first-try accepts ÷ first-try accepts, over the last **14 days**, with a minimum of **6** first-try accepts. |
| **Burst** | 3 or more Medium/Hard problems accepted inside 10 minutes. |
| **Shared answers (cluster)** | The same problem accepted by 3 or more students **of one campus** inside 5 minutes. Counted per student. |

| Tier | Needs |
|---|---|
| **Review** | Fast share ≥ 70% **and** a burst. |
| **High** | Review **and** in at least 2 shared-answer clusters. |

Why a combination: backtested on 294 students before building, the median gap between two accepted
Mediums on assigned problems was 70 s and 47% were under a minute, so "two accepts a minute apart" alone
flags more than half the programme. On that snapshot the combined rule flagged 16 of 255 solvers (Review)
and 3 of them High.

Both **assigned and non-assigned** problems are covered; the evidence says which each example was.
A problem whose difficulty is not known is left out and counted, never guessed.

## How it runs

1. `PaceService.recompute(day)` reads the submission mirror, applies the rule, and upserts one
   `pace_flags` row per flagged student per day. It never touches the review columns
   (`status`, `reviewedBy*`, `reviewNote`), so a recompute cannot undo a mentor's decision.
2. It runs **after every sync that brought in new submissions** (best effort: a failure is logged and
   never fails the sync), and on demand:
   - `POST /api/v1/pace-flags/recompute` `{ "day": "YYYY-MM-DD" }` (ADMIN, optional day)
   - `POST /api/v1/internal/pace-flags` (CRON_SECRET), same body, plus `maxLookups`.
3. Difficulty for assigned problems comes from `problems`; for the rest from `problem_difficulties`, a
   small cache filled from LeetCode, at most 150 problems per run (60 after a sync) so a first run on a
   large mirror stays bounded. Run the recompute a few times to fill it.
4. Campus Analysis reads the flags for the selected dates: the highest tier, then the latest day.
   A flag marked `FALSE_POSITIVE` is not shown there (it stays on the student's page).

## Data

- `pace_flags` (`PaceFlag`): one row per student per day computed, only for flagged students. Holds the
  measurements, the reasons and the fastest examples as `evidence`, and the review columns
  (`status` OPEN / REVIEWED / FALSE_POSITIVE / CONFIRMED, who, when, note).
- `problem_difficulties` (`ProblemDifficulty`): `titleSlug → difficulty` only. Deliberately not `problems`,
  so a problem a student practised alone never appears in the Question Bank or an assignment picker.

## Reviewing a flag

Click a badge in Campus Analysis to open the student. The **Pace review** panel on their page lists their
flags (newest first) with the evidence: the reasons, the three fastest accepts (problem, difficulty, seconds
after the previous submission, assigned or not, time in IST). Record one decision, with an optional note
(up to 500 characters):

| Decision | Meaning | In Campus Analysis |
|---|---|---|
| **Reviewed** | Looked; nothing conclusive either way. | Badge stays, with a tick. |
| **False positive** | Looked; this is normal for this student. | Hidden (still on the student's page). |
| **Confirmed** | Spoke to the student; the concern is real. | Badge stays, with a tick. |
| **Reopen** | Put it back to not reviewed. | Shown normally. |

How a decision spreads:

- **To the student's other open flags from the same stretch of activity** (within 13 days either side, since
  their 14-day windows overlap), so dismissing the latest day does not leave an older one to reappear in a
  wider date range. It never overwrites a decision already recorded on another flag, and **never reaches a
  later flag that escalated from Review to High**: that student has done something nobody looked at.
- **To tomorrow's flag.** Flags are recomputed daily, so a student who keeps the same pattern is flagged
  again. A decision made in the last 13 days is carried to the new day's flag (reviewer and note included),
  except on that Review to High escalation. Without this a false positive would have to be dismissed every
  morning.
- A recompute of the same day never touches a decision.

Who can do what:

| | Read a student's flags | Record a decision | Recompute |
|---|---|---|---|
| Admin | any student | yes | yes |
| Mentor | students at their own campuses only (others: "not found") | yes, same limit | no |
| Viewer / student | no | no | no |

Mentors are otherwise view-only; deciding is a deliberate, single-route exception
(`@AllowsReadOnlyWrite()` on `POST /pace-flags/:flagId/review`) so the people who talk to the students can
act on what they find. Every decision is written to the audit log (`PACE_FLAG_REVIEWED`).

API: `GET /api/v1/pace-flags/students/:studentId`, `POST /api/v1/pace-flags/:flagId/review`
`{ "status": "REVIEWED" | "FALSE_POSITIVE" | "CONFIRMED" | "OPEN", "note": "..." }`.

## Limits to keep in mind

- LeetCode exposes a student's latest 20 submissions per read and the sync runs every few hours, so a
  very heavy session between two syncs can have older submissions the tool never saw. The flags are a
  minimum, as fresh as the last sync.
- The thresholds come from one snapshot. Re-check them after a couple of weeks of live data.
