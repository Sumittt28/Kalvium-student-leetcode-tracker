# Coding Hours submission window

From **Monday 12 October 2026**, a Coding Hours assignment dated `D` counts only submissions made
**on `D` itself, from 00:00:00 up to and including 23:59:59**, India time. Nothing before or after
that counts as solved, attempted or scored for it.

> **History.** The window was originally 16:00 on `D` to 15:59:59 on `D + 1`. On 28 Oct 2026 it became
> the whole assignment day (commit `9d608d5`), because students are given the problems in the morning
> and solve them that afternoon: the 16:00 start pushed those same-day solves into the previous day's
> window, where they matched no assignment and scored zero. The single definition is
> `SUBMISSION_WINDOW_OPEN_MINUTE` in `packages/shared/src/domain/submission-window.ts`; **if this
> document and that file ever disagree, the file is right.** A problem solved last week earns nothing unless
the student submits it again inside the window.

Assignments dated before 12 Oct keep the earlier rule ([HISTORICAL_SYNC.md](HISTORICAL_SYNC.md)):
no stored result changed, because the switch is by assignment date and not by when the code shipped.
Infosys Preparation and baseline tests are not affected.

## What is and is not stored

Every submission is still mirrored, exactly as before. LeetCode only exposes a student's last 20, so
history cannot be rebuilt; the window decides what is **counted**, not what is **stored**.

## Where the rule lives

One definition, `packages/shared/src/domain/submission-window.ts`, read by:

| Surface | How |
|---|---|
| Daily score, streaks, leaderboard, reports, email | `calculateAssignmentCompletion` drops out-of-window submissions before matching, so the stored `DailyStatus` / `DailyProblemStatus` follow |
| Campus Analysis | reads those same stored statuses |
| Attempts Analysis | `attemptWindows` gives a windowed day an exact whole-day window |
| Smoke test | `attempts-check.service.ts` re-implements the rule in SQL (reading the same `SUBMISSION_WINDOW_OPEN_MINUTE`) and must agree with the service |
| Live dashboard "proven solved" | filters by `submittedAt` inside the window |
| Sync | a submission can change the *previous* day's result too, so both days are recomputed |

## Consequences worth knowing

- **A day is final at midnight** (23:59:59 India time). The rollup runs at **17:20 IST the next day** and the
  daily email report at **17:50 IST** (`rollup.yml`, `daily-report.yml`), after the syncs that mirror any
  late submissions; that is conservative, not required by the window. Until midnight a day's figures are
  still moving.
- **Completion time is measured from when the assignment opened (midnight).** `DailyStatus.completionMinute`
  is minutes since 00:00 for windowed days, so 09:20 is 560 and 18:00 is 1080 and "earlier is better"
  holds. The early-finish tiers (before 9h / 12h / 18h) and the Early Bird badge mean hours **after the
  window opened** — 09:00, 12:00 and 18:00. Change `earlyCompletion` in the scoring config if different
  tiers are wanted.
- **Windows tile exactly.** The end is 23:59:59.999 and the next window opens at 00:00:00.000, so a
  submission belongs to at most one assignment day. The same problem assigned on two days has two
  separate windows.
- **`COMPLETION_RULES_VERSION` was not bumped,** on purpose: the rule changes nothing already stored.
  If the cut-over date is ever moved *earlier*, bump it then.

## Reading the Campus Analysis "Solved this week" columns

Two different rules sit side by side on that page, and they are meant to:

| Column | Counts an assigned problem as solved when... |
|---|---|
| **Solved** (Weekly) | it was solved **on its own assignment day** (the window rule above) |
| **Total − Others** | it was solved **on any day that week**, Monday up to the End Date |

The difference is **Other day**: assigned problems solved late (a catch-up) or early. It is shown as its
own column so every row balances:

    Total  =  Solved (on the day)  +  Other day  +  Others
    Total − Others  =  assigned problems solved that week, on any day

Other day is display only. It never changes a score, band, streak or rate. The identity is asserted on
every row by `analytics/campus-practice.e2e-spec.ts`.

## Changing it

The cut-over date, opening minute and window length are constants in `submission-window.ts`. The SQL in
`attempts-check.service.ts` reads the same opening minute, so it follows automatically; the two workflow
schedules still have to be moved by hand if the window changes. Tests:
`submission-window.spec.ts`, `assignment-completion-window.spec.ts`, and the database suite
`scoring/submission-window.e2e-spec.ts` (which also checks the service against the SQL).

## Streaks restart on 12 Oct 2026

With the tweaked initiative, **every streak and "longest streak" starts at 0 on Monday 12 Oct 2026**
and counts only days from then on, using the window above. Nothing earlier contributes to either.

- **Shown totals** (leaderboard, mentor view, dashboard, profiles, student portal, badges) are rebuilt
  with `countFromDayKey: STREAKS_COUNT_FROM_DAY`, so they read 0 now and grow from Monday. They update
  on the next sync.
- **Streak points in the daily score** (2 per streak day, capped at 30) restart too: a day on or after
  12 Oct is scored with a streak counted from 12 Oct.
- **History is not rewritten.** A day before 12 Oct keeps its original streak (`streakFloorFor` returns
  no floor for it), so recomputing 5 Oct reproduces 5 Oct's original score and stored `streakAtDay`.
  Profile pages that show an old day's streak still show what it was then.
- **Consistency of a restart is by assignment date,** like the window. A student who joins after 12 Oct
  counts from joining (the later of the two dates wins).
- To undo: set `STREAKS_COUNT_FROM_DAY` back (or remove the option in the three callers) and let the
  next sync rebuild the totals; the old figures are still derivable from `DailyStatus`.
