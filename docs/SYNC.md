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

GitHub documents `schedule` as best effort (delayed or dropped under load, worst at the top of the hour),
and for this repository it turned out to be far worse than the sync alone:

- After the schedule was tightened to every 10 minutes, GitHub started the workflow **zero times in the next
  9 hours**. The data was 8.6 hours old on the morning of 12 Dec.
- Every other scheduled workflow here is throttled the same way: the smoke test, set to every 30 minutes,
  ran **2 times in 36 hours** (about 72 expected), and the daily report and nightly rollup ran late or not at
  all. That is a GitHub-side limit on this repository, not something a cron line can fix.
- A **manually dispatched** run, on the other hand, starts at once.

So the fix is several independent triggers, one of which does not use GitHub's scheduler at all, plus one place
that makes sure they cannot pile up.

## How it works now

Everything that wants fresh data asks the same question (`SyncFreshnessService.ensureFresh`): *is the last
full sync recent enough, is one already running, or should one start?*

| Answer | Meaning |
|---|---|
| `FRESH` | A full sync finished recently enough. Nothing starts. |
| `RUNNING` | A full sync is in progress. Nothing starts; the caller joins it. |
| `STARTED` | Neither, so exactly one job was created. |

Calls are serialised, so ten people and two schedulers asking at the same instant still start **one** sync.
A job that is still `RUNNING` after 20 minutes is treated as dead (a deploy or restart kills a sync in flight
and leaves it stuck) and no longer blocks anything; it is marked `FAILED` with the reason so the history is honest. A re-sync of one student's row is a real job but is **not** a "full sync": it neither
makes the data look fresh nor blocks a full one.

### The triggers (all free)

1. **The tool itself.** While a mentor or admin has the tool open, it asks `POST /sync/ensure-fresh`
   on opening, every 5 minutes, and when a tab comes back to the front. If the data is over **15 minutes**
   old and nothing is running, a sync starts; when it finishes the open page refreshes its own tables. This
   needs no setup and covers the time people are actually looking at the data. (Viewers do not trigger it.)
2. **GitHub Actions, as a self-renewing chain** (`.github/workflows/sync.yml`). Because GitHub's scheduler is
   not dependable here, each run ticks the backend and then **dispatches the next run itself**, which does start
   promptly. By day a run does 3 ticks, 9 minutes apart (about 27 minutes), then starts its successor, so the
   backend is asked about every 9 minutes. A sync starts only when the last one is more than 8 minutes old, and takes
   about 3.5 minutes, so in practice a sync runs every **15 to 20 minutes** (the data is rarely older than that
   while the chain is running). To sync more often, lower `maxAgeMinutes` (the workflow's input; 4 gives a sync
   about every 9 minutes at roughly 40% duty). Overnight (00:00 to 05:59 India time) it ticks once an hour so the
   free-tier API can sleep and Render's 750 free hours a month are not all used. The old `schedule` cron
   (`4,34 * * * *`) stays only as a revival if a link ever breaks. Safeguards:
   - **Outage-proof:** the successor is started even if the backend was down.
   - **No chain multiplication:** a run does not start a successor if one is already waiting, and the
     concurrency group allows one running plus one waiting.
   - **Kill switch:** `gh variable set SYNC_CHAIN --body off` stops it. A run reads the variable when it starts, so
     the run already in progress starts one last short successor, and that one stops. Restart with
     `gh variable set SYNC_CHAIN --body on` and `gh workflow run sync.yml`.
   - Free and unlimited because the repository is **public**. If it ever becomes private, switch the chain off:
     running 24/7 would use up the free Actions minutes. Use an external scheduler (below) instead.
   - Run it with short intervals to test: `gh workflow run sync.yml -f ticksPerRun=2 -f tickEveryMinutes=1`.
   (A run started by hand with other intervals passes them on to its successors, so reset with a plain
   `gh workflow run sync.yml` afterwards.)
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
10 minutes never sleeps (about 744 hours in a 31-day month; the GitHub chain's hourly overnight ticks let it sleep part of the night, about 620 hours). That fits if this API is the only free web
service on the Render account. If it is not, make two jobs instead: every 10 minutes from 06:00 to 23:59 IST
and every 60 minutes from 00:00 to 05:59 IST (the service then sleeps part of the night).

A first call after the service has been asleep can time out (cron-job.org waits 30 seconds, a cold start takes
about a minute). That is harmless: the call still wakes the service and the next tick works.

## Checking that it works

Is the chain alive? A new run should appear about every 27 minutes by day (hourly overnight):

```bash
gh run list --workflow sync.yml --limit 10 --json createdAt,event,status,conclusion
```

If the newest run is older than an hour in daytime, the chain has broken: start it with `gh workflow run sync.yml`
(and check that `SYNC_CHAIN` is not `off`: `gh variable list`).

What did the server record? `GET /api/v1/sync/jobs` lists jobs with their `trigger`: `CRON` for a scheduler
tick, `API` for the tool refreshing itself, `MANUAL` for the button.

## Limits

- It cannot recover submissions LeetCode no longer shows: a student who makes more than 20 submissions
  between two syncs loses the oldest. More frequent syncs make that rarer, not impossible.
- A sync still takes minutes. "Synced 3m ago" means the last full sync finished 3 minutes ago.
- One API instance is assumed: the check-then-start step is serialised in process. A second instance would
  need a database lock instead.
