# How the data stays fresh (sync)

The tool reads each student's latest submissions from LeetCode ("a sync"). A full sync reads about 420
students (294 active, plus Infosys-enrolled ones) and takes **3 to 7 minutes**. LeetCode only shows a
student's **latest 20 submissions** per read, so the longer the gap between syncs, the likelier a very
active student's older submissions are never seen.

## The problem this design fixes

Until December 2026 the only automatic trigger was a GitHub Actions schedule. Measured over 300 runs
(13 Oct - 11 Dec 2026):

- It was configured for about **19 runs a day** and GitHub started **2 to 5**.
- Median gap between runs **4.6 hours**, 90th percentile 9 hours, longest silence **24.9 hours**.
- Every run that did start succeeded. The runs were not failing; GitHub was not starting them.
- So people pressed **Sync** by hand: 31 of the last 60 syncs were manual.
- Nothing stopped overlaps: a manual sync and a scheduled one ran on top of each other on 11 Dec.

GitHub documents `schedule` as best effort (delayed or dropped under load, worst at the top of the hour).
No configuration makes it reliable, so the fix is several independent triggers plus one place that makes
sure they cannot pile up.

## How it works now

Everything that wants fresh data asks the same question (`SyncFreshnessService.ensureFresh`): *is the last
full sync recent enough, is one already running, or should one start?*

| Answer | Meaning |
|---|---|
| `FRESH` | A full sync finished recently enough. Nothing starts. |
| `RUNNING` | A full sync is in progress. Nothing starts; the caller joins it. |
| `STARTED` | Neither, so exactly one job was created. |

Calls are serialised, so ten people and two schedulers asking at the same instant still start **one** sync.
A job that is still `RUNNING` after 20 minutes is treated as dead (a server restart leaves it stuck) and no
longer blocks anything. A re-sync of one student's row is a real job but is **not** a "full sync": it neither
makes the data look fresh nor blocks a full one.

### The triggers (all free)

1. **The tool itself.** While a mentor or admin has the tool open, it asks `POST /sync/ensure-fresh`
   on opening, every 5 minutes, and when a tab comes back to the front. If the data is over **15 minutes**
   old and nothing is running, a sync starts; when it finishes the open page refreshes its own tables. This
   needs no setup and covers the time people are actually looking at the data. (Viewers do not trigger it.)
2. **GitHub Actions** (`.github/workflows/sync.yml`): a tick every 10 minutes on off-peak minutes
   (`4,14,24,34,44,54`). It calls `POST /internal/sync/tick` and returns at once instead of holding a runner
   for the whole sync. Best effort, as above, but it now has many chances instead of one.
3. **An external free scheduler** (recommended, section below): the only trigger that does not depend on
   GitHub's scheduler or on someone having the tool open.
4. **The Sync button**: still there. Pressing it while a sync runs, or just after one finished, reports that
   sync instead of starting another.

### The tick endpoint

`POST /api/v1/internal/sync/tick`, header `Authorization: Bearer <CRON_SECRET>`, optional body
`{"maxAgeMinutes": 8}` (default 8, `0` = sync now, max 240). It answers in milliseconds:

```json
{ "ok": true, "state": "FRESH", "jobId": null, "lastFullSyncAgeSeconds": 212, "maxAgeMinutes": 8 }
```

It is safe to call far more often than you want syncs: if the last full sync is younger than
`maxAgeMinutes`, or one is running, nothing starts.

## Recommended: add one external scheduler (about 5 minutes, free)

[cron-job.org](https://cron-job.org) is free, runs per minute if you like, and can send a POST with a header.

1. Create a free account and click **Create cronjob**.
2. **URL:** `https://<your-render-service>.onrender.com/api/v1/internal/sync/tick`
3. **Schedule:** every **10 minutes**. Set the time zone to Asia/Kolkata.
4. **Advanced**: request method **POST**; headers
   `Authorization: Bearer <the same CRON_SECRET as the GitHub secret>` and `Content-Type: application/json`;
   request body `{"maxAgeMinutes":8}`.
5. Turn on "notify me when the job fails".

Keeping it awake costs hours: Render's free tier gives 750 hours a month and a service that is pinged every
10 minutes never sleeps (about 744 hours in a 31-day month). That fits if this API is the only free web
service on the Render account. If it is not, make two jobs instead: every 10 minutes from 06:00 to 23:59 IST
and every 60 minutes from 00:00 to 05:59 IST (the service then sleeps part of the night).

A first call after the service has been asleep can time out (cron-job.org waits 30 seconds, a cold start takes
about a minute). That is harmless: the call still wakes the service and the next tick works.

## Checking that it works

How often is GitHub actually running the workflow?

```bash
gh run list --workflow sync.yml --limit 100 --json createdAt,conclusion
```

Count runs per day (target: close to 144 at one every 10 minutes; the old schedule achieved 2 to 5).

What did the server record? `GET /api/v1/sync/jobs` lists jobs with their `trigger`: `CRON` for a scheduler
tick, `API` for the tool refreshing itself, `MANUAL` for the button.

## Limits

- It cannot recover submissions LeetCode no longer shows: a student who makes more than 20 submissions
  between two syncs loses the oldest. More frequent syncs make that rarer, not impossible.
- A sync still takes minutes. "Synced 3m ago" means the last full sync finished 3 minutes ago.
- One API instance is assumed: the check-then-start step is serialised in process. A second instance would
  need a database lock instead.
