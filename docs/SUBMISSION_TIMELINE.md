# Submission timeline

For one student on one day: their submissions in the order they were made, with **the time between each
one and the one before**. Q1 at 10:01:00, Q2 at 10:02:00, Q3 at 10:02:15 reads as "Q2 1m 00s after Q1, Q3
15s after Q2". On a student's page, **Submission timeline** (mentors and admins only).

## It is only data

No "fast" or "slow", no highlight, no threshold, no flag, no score. What a gap means is for the person
reading it to decide. A test asserts the response carries no such field, and that looking at a timeline
writes nothing about the student.

## What each row shows

| Column | Meaning |
|---|---|
| # | Position in the day. |
| Time | To the second, in IST. |
| Problem | Link to LeetCode. |
| Difficulty | From LeetCode; **Unknown** when not known yet (never guessed). Problems outside Coding Hours sets are looked up and cached. |
| Set | **Assigned** (in a Coding Hours set given to the student's campus) or **Own practice**. |
| Result | Accepted / Not accepted. |
| Since previous submission | Time since the previous submission of any kind, a failed attempt included: how long since the student last pressed Submit. |
| Since previous accepted | For an accepted row: time since the previous *accepted* one. This is the "Q1 solved to Q2 solved" gap, however many failed attempts came between. |

Two submissions in the same second show a gap of `0s` and keep a fixed order. The first row of the day has
no gap (a dash).

## Opening it

- Campus Analysis, **click a student's name**: opens their latest day with submissions.
- Campus Analysis, **click a day's "Att" number**: opens that student on that day.
- On the student page: pick any day with the date box, or one of the recent-day chips (they show the count).
- `GET /api/v1/submission-timeline/students/:studentId?day=YYYY-MM-DD` (day optional).

Admins see any student; a mentor only students at their own campuses (others answer "not found"); a viewer
or student cannot open it.

## Limits

It reads the submission mirror, so it is **as fresh as the last sync** (the screen says how long ago), and
LeetCode only exposes a student's latest 20 submissions per read, so a very busy stretch between two syncs
can be missing some. Nothing in the tool can see the code, the runtime, or when the student opened the problem.
