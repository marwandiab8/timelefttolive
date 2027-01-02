# Time Left To Live

A private life-calendar and mortality-awareness dashboard. Users sign in, create a personal profile, and see one square per week from birth until a target age. Each year is one horizontal row with 52 week cells.

## Features

- Firebase Auth with Google and email/password sign-in.
- Owner-owned Firestore calendar data.
- Full-width 52-week life heatmap: weeks lived are solid, weeks ahead are outlines, the current week is highlighted, a gap follows every tenth year, each week's square is split into coloured wedges, one per event (up to four, then a count). A summary above it leads with the weeks you have left.
- **Colour lived weeks by** Events (the default), **How the week went** (the weekly review's rating, one colour ramp from Rough to Great) or **With the boys** (how many of the week's days were yours under the schedule, from the day it began: `custodySchedule.since`, set in Edit kids and schedule; a square is coloured only with 4 or more days with you: squares start on your birthday's weekday and usually straddle a handover, and with a 7-day square exactly one of two neighbours reaches 4, so they alternate every year). In the last two, a dot marks a week with a note or journal entry, and event wedges are hidden. The choice is remembered on the device (`lifeHeatmapLivedMode`). Logic in `src/utils/livedWeeks.js`.
- Click any week to see the seven individual dates inside that week.
- **Still ahead**, under the summary: the weekends, summers, Christmases and birthdays left before your target age. **Time with my boys**: who has them this week under the every-other-week schedule, and a card per child with age, grade (moves up each September), school, your notes, weeks left with you before 18, the summers, Christmases and birthdays left before 18, and whose week the next birthday falls in.
- **Kids' milestones and heights.** Each card names the next milestone: the 16th birthday (an Ontario G1 licence), the end of Grade 8 and of Grade 12 (June of that school year, from the grade) or the 18th, with a countdown and, for a birthday, whose week it falls in. A **Coming up** list under the cards gives the next six across the family (`src/utils/childMilestones.js`). Each card also shows the child's height history: the latest height, the change since the reading before, a small growth line, and any reading kept as written because it doesn't read cleanly (`5' 10 9/8"`), flagged to check. **Heights** (owner only) adds a height by date in feet, inches and fractions (or cm), corrects one, or removes one; heights are private unless shared with viewers (`src/utils/childMeasurements.js`). Detail rows already copied into the history are no longer shown twice. A child with "Height, <date>" detail rows gets **Move height notes**: the dialog lists them, **Copy them in** saves them to the history (private, the odd ones flagged), and only then **Take them off the profile** removes those rows from the calendar document, which viewers can read. `npm run migrate:heights` does the same from the command line.
- **Before it's too late: things to do**, under Time with my boys: one list for you and the boys. Each item has who it's for, an optional deadline (before someone turns an age, a summer or a Christmas, a date) and the chances left before it: your weeks with them when it involves a boy on the schedule, then summers (a year or more away) or weekends. An item can be placed in one of your next eight weeks with the boys, and the list names what's planned for your next one. Done items stay as a record. Each kid card lists the things to do together. Private unless shared (`src/utils/thingsToDo.js`).
- **On this day**, under Still ahead: one line with what happened 1, 2, 5 and 10 years ago today (what you wrote that day, calendar events, saved photos and files, that week's review and, for the owner, tracked activity). It opens into a short list per year, and each year's date opens that day. A longer event that was already under way shows with its dates and only leads the line when nothing else happened; an ongoing one is only named on the day it began. Shown only when one of those days has something; a viewer sees only what's shared with viewers. Logic in `src/utils/onThisDay.js`.
- **Search** (the Search button, or press `/`): finds words in day notes, calendar events, weekly reviews, things to do and heights. Every word has to be there, in any order; "quoted words" have to be together; case and accents don't matter. A child's name also finds the things to do they're part of. Results are newest first with the words marked; each opens its day, the week of a review, or (for the owner) the plan or the child's heights. It runs in the browser on what's already readable, with no index; the day notes are only loaded while search is open, and a viewer finds only what's shared with viewers. GridlineAI journal text isn't searched. Logic in `src/utils/search.js`.
- **Year in review** (Year in review on any year of the calendar): one page per life year, birthday to birthday, and "so far" for the year you're in. The year's 52 squares coloured by rating with a band for the days with the boys, how many weeks got each rating, the average and intentions kept; the best weeks with what was written (each opens its week); days with the boys out of the days the schedule covered; things to do that were done; events that began and how many days have something written; the kids' latest height and how much they grew; and, for the owner, the year's tracked time by activity. Print gives a plain page with only the review on it. A viewer's page has only what's shared with viewers and no tracked time. Logic in `src/utils/yearInReview.js`.
- **Weekly review** (owner only): while last week's square has no review (or on the last day of this one), a card under Still ahead asks how the week went. The review shows the week in numbers (days with the boys, tracked time by category, targets met, days with something written down), asks whether last week's intention happened, and takes a rating (Rough to Great), what mattered, one moment, and one intention for next week, which the card then carries through the week. A week can be skipped. A reviewed week shows its review at the top of the week view, where any past week can also be reviewed. Reviews are owner-only unless shared with viewers. Logic in `src/utils/weeklyReview.js`.
- **Sunday digest** (`/#digest`, owner only, linked from the review card): every Sunday at 7 pm, if turned on, the week in numbers, targets met and missed, one moment, and next week's days with the boys, plans and milestones, as a notification on the home-screen app (numbers only, since it can show on a locked phone) and/or an email to your own sign-in address. The page previews this week's digest and has a test send. Setup (Web Push key, Gmail app password as secrets) and deploy steps: `docs/weekly-digest.md`.
- **On the phone**: Share, then Add to Home Screen in Safari installs it as an app (`public/manifest.webmanifest` and the iPhone meta tags in `index.html`). **Quick capture** (`/#capture`, also a shortcut in the manifest) opens straight to today: a line of text, added to the day's notes with the time, and a photo from the camera or library, both private unless shared. New day notes, uploads and links are private (`ownerOnly`) by default; sharing with viewers is a choice each time. Firebase Hosting serves the page with `Cache-Control: no-cache` and the hashed bundles under `/assets/` as immutable, so a phone picks up a deploy at once instead of up to an hour later.
- Daily journals, tags, links, file/image uploads, and external Firebase record metadata links.
- Date-range events with visibility and overlap indicators.
- Viewer invites with read-only access for accepted viewers.
- Firestore and Storage rules for owner/viewer permissions.
- Owner-only **Activity dashboard** (`#activity`): a day/week/month/year "time wheel" drawn as lit crystal, with a Share or Clock layout for a day, a comparison ring against the previous period or your recent normal, untracked time as a frosted segment, moments as beads on the rim, per-category targets, small multiples for the days of a week or the weeks of a month, keyboard shortcuts, and a save-as-image button; plus a chronological timeline, all-time totals, work attendance, workout summaries, journal notes and photos, all derived from ingested life events. Entries can be added by hand (**Add an activity**), edited or deleted, and **Needs attention** lists the period's gaps (sessions missing an end, thinly tracked days, nights that arrived more than once) with a fix for each. Overlapping sleep reports of one night count once. Main-calendar events show there too, all day, on the days they cover (every day for an event up to a month long, the first and last day of a longer one unless it is set to show every day). An ongoing event ("carry it every day until I stop it") has no end date yet and shows on every day through today; stopping it keeps those days.
- **Google Calendar** (owner only, off until turned on): everything on the Activity page also goes into a separate Google Calendar, "Time Left To Live Activities", within about two minutes, so the normal calendar stays as it is. Everything older follows over about a week. Journal words and photos stay in the app. Setup and deploy steps: `docs/activity-google-calendar.md`.
- Life-event ingestion API (`POST /api/v1/life-events` and `:batch`) that other apps (aigridline/GridlineAI, GYM-K2, Darts tracker, MyDoubleProgress, Apple Shortcuts via aigridline, and DartConnect online matches through the DartConnect Inbox Apps Script in `~/Documents/dartconnect-inbox`) write to with per-connection bearer tokens. **Linked Sources** creates a connection and its token (**Create token** / **Replace token**); the token is shown once, with the endpoint and IDs, ready to paste into the source app. Darts life events (`activityFamily: darts`) always count as Darts in the Activity dashboard, whatever their title says.

## Firebase Setup

1. Create a Firebase project.
2. Register a Web App in Project Settings.
3. Enable Authentication:
   - Add Google provider.
   - Add Email/Password provider.
4. Enable Cloud Firestore.
5. Enable Firebase Storage.
6. Install and log in to Firebase CLI:
   ```bash
   npm install -g firebase-tools
   firebase login
   ```
7. Select or confirm the project:
   ```bash
   firebase use YOUR_FIREBASE_PROJECT_ID
   ```

## Environment Variables

Create a local `.env` file from `.env.example` and paste your Firebase Web App config:

```bash
cp .env.example .env
```

Required keys:

```bash
VITE_FIREBASE_API_KEY=
VITE_FIREBASE_AUTH_DOMAIN=
VITE_FIREBASE_PROJECT_ID=
VITE_FIREBASE_STORAGE_BUCKET=
VITE_FIREBASE_MESSAGING_SENDER_ID=
VITE_FIREBASE_APP_ID=
```

Do not commit `.env`. It is ignored by git.

## Run Locally

```bash
npm ci
npm run dev
```

To click through the app without touching real data, use the emulators of the `demo-timelefttolive` project, in three terminals:

```bash
npm run emulators         # Auth, Firestore and Storage emulators (needs Java 21)
npm run seed:emulators    # a demo calendar: four kids, a custody schedule, events, notes, two weeks of activity
npm run dev:emulators     # the app at http://localhost:5174, pointed at the emulators
```

Sign in with the demo owner or viewer account; the emulator-only passwords are at the top of `scripts/seed-emulators.mjs`. Run the seed again to reset the demo data. The demo settings live in `vite.config.js` under the `emulators` mode, so the scripts work the same in cmd.exe, PowerShell and POSIX shells; a real build never uses them.

On Windows (the Surface), the project runs on a portable Node 22 and Temurin JDK 21 in `C:\Users\ashtr\tools` (`node-22`, `jdk-21`). The JDK is on the user `PATH` with `JAVA_HOME` set; put `C:\Users\ashtr\tools\node-22` first on `PATH` in the terminal you use for this repo, since the system Node is newer than the functions' Node 22.

## Build

```bash
npm ci
npm run build
```

## Deploy

```bash
npm ci
npm --prefix functions ci
npm run build
firebase deploy --only hosting,functions,firestore,storage --project YOUR_FIREBASE_PROJECT_ID
```

Production deploys are checked first (`scripts/deploy-check.mjs`, the hosting and functions predeploy in `firebase.json`). They stop unless what is deployed is committed and pushed to GitHub. For hosting, `dist` must also be a fresh `npm run build` of that commit, made with `VITE_FIREBASE_VAPID_KEY` in `.env` (without it the digest notifications stop), and must contain the commit that is live now, so a deploy from one machine can't remove work deployed from another. Every build writes `dist/build-info.json` (commit, mode, whether the web-push key was set), so `https://timelefttolive.web.app/build-info.json` shows what is live. To roll back, deploy a revert commit or use the Hosting console. Staging deploys only need a `build:staging` build.

The Hosting config serves the Vite `dist` folder and rewrites all routes to `index.html`, except the `/api/...` routes listed under [Cloud Functions](#cloud-functions), which are rewritten to functions. Deploy `functions` together with `hosting`, otherwise those API routes have no backend.

Always pass `--project` explicitly. `.firebaserc` defines `production` (`timelefttolive`) and `staging` (`timelefttolive-stg-go`) aliases, and `npm run build:staging` builds against staging and refuses to embed the production project. See [docs/timelefttolive-life-event-ingestion-staging-plan.md](docs/timelefttolive-life-event-ingestion-staging-plan.md).

## Test

```bash
npm run test:frontend    # vitest, src/
npm run test:functions   # node --test, functions/src/
npm run test:rules       # Firestore rules, needs Java for the emulator
npm run test:hosting     # hosting rewrites + ingestion through the emulators
npm run test:staging-tools  # staging fixture and smoke-test helpers
npm test                 # all of the above
```

The functions require Node 22 (see `functions/package.json`).

GitHub Actions (`.github/workflows/ci.yml`) runs all of these on every push to `main` and every pull request, in two jobs: one for the frontend, functions and build, and one for the Firestore rules and hosting tests. The emulator job uses Java 21 and the `demo-timelefttolive` project, so it needs no credentials. To reproduce it locally, add `-- --project demo-timelefttolive` to `npm run test:rules` or `npm run test:hosting`.

## Viewer Sharing

The owner opens **Manage viewers** and invites a viewer by email. The invite is stored at:

```text
lifeCalendars/{calendarId}/viewers/{viewerEmail}
```

When that viewer signs in with the same email, they can accept the invite. The email must be verified: Google accounts already are, and email/password accounts are sent a verification link on sign-up (the dashboard offers to resend it). Firestore and Storage rules check `email_verified` on the ID token, so an unverified account cannot accept an invite or read shared data. Accepted viewers can read:

- the calendar profile,
- events marked `visibility: "viewers"`,
- daily entries marked `visibility: "viewers"`,
- attachments marked `visibility: "viewers"`,
- weekly reviews shared with viewers (`visibility: "viewers"`).

Viewers cannot create, edit, upload, or delete data. Owner-only records are hidden by Firestore rules and filtered in the UI.

## Firestore Model

```text
users/{uid}
lifeCalendars/{calendarId}
lifeCalendars/{calendarId}/viewers/{viewerEmail}
lifeCalendars/{calendarId}/events/{eventId}
lifeCalendars/{calendarId}/dailyEntries/{YYYY-MM-DD}
lifeCalendars/{calendarId}/dailyEntries/{YYYY-MM-DD}/attachments/{attachmentId}
lifeCalendars/{calendarId}/dailyEntries/{YYYY-MM-DD}/externalItems/{externalItemId}
lifeCalendars/{calendarId}/weeklyReviews/{YYYY-MM-DD}
lifeCalendars/{calendarId}/childMeasurements/{childId-kind-YYYY-MM-DD}
lifeCalendars/{calendarId}/plans/{planId}
lifeCalendars/{calendarId}/sourceConnections/{connectionId}
lifeCalendars/{calendarId}/lifeEvents/{lifeEventId}
```

Server-only collections (no client access) under each calendar: `sourceConnectionSecrets`, `lifeEventTombstones`, `ingestionDeadLetters`, `rawIngestionPayloads`. `externalIndex` and `externalNeedsDateReview` are owner-readable but server-written. `lifeEvents` is owner-read-only; every write goes through Cloud Functions.

`weeklyReviews/{weekStart}` holds one review per life-calendar square, keyed by the square's first day (squares start on the birthday's weekday, so this is not a Monday): `weekStart`, `weekEnd`, `rating` (1 to 5 or null), `mattered`, `moment`, `intention`, `intentionKept` (`yes`, `partly`, `no` or null, about the previous week's intention), `numbers` (the week's totals when it was saved), `visibility` (`ownerOnly` by default, or `viewers`), `createdAt`, `updatedAt`. The rules check the key matches `weekStart`, the visibility and the rating.

`childMeasurements/{childId-kind-date}` holds one reading per child, kind and day (so saving the same day again corrects it): `childId`, `kind` (`height` for now), `measuredOn`, `valueMm` (whole millimetres, or null when the text doesn't read cleanly), `asWritten` (the text as entered), `needsCheck`, `note`, `visibility` (`ownerOnly` by default, or `viewers`), `source` (`manual` or `migratedDetail`). The rules check the kind, the date, the visibility and that `valueMm` is null or a whole number from 1 to 2,999.

`plans/{planId}` holds the things to do: `title` (1 to 200 characters), `notes`, `who` (`me` and/or child ids), `deadline` (null, `{ kind: 'age', personId, age }`, `{ kind: 'season', season: 'summer' | 'christmas', year }` or `{ kind: 'date', date }`), `plannedWeekStart` (the first day of one of your weeks with the kids, or empty), `doneOn` (empty or YYYY-MM-DD), `visibility` (`ownerOnly` by default), `createdAt`, `updatedAt`.

Storage uploads are stored at:

```text
lifeCalendars/{calendarId}/dailyEntries/{YYYY-MM-DD}/{filename}
```

## External Firebase Records

`src/services/externalRecords.js` stores cross-project references as attachment metadata only. It does not perform Admin SDK access or cross-project reads. Add credentials or callable backend support later if direct import is required.

## External Daily Links

The app supports linked source records under:

```text
lifeCalendars/{calendarId}/dailyEntries/{YYYY-MM-DD}/externalItems/{externalItemId}
```

Owners can manage source app connections from **External sources**. Day detail groups linked reports, pictures, workouts, MyDoubleProgress records, darts records, and other items. Connector/mapping details and example payloads are in [docs/external-daily-links.md](docs/external-daily-links.md).

## Cloud Functions

All functions live in `functions/` and run in `northamerica-northeast1`, except the Firestore trigger, which runs in `us-central1` because the database is in `nam5`.

| Function | Route / trigger | Purpose |
| --- | --- | --- |
| `apiV1LifeEvents`, `apiV1LifeEventsBatch` | `POST /api/v1/life-events`, `/api/v1/life-events:batch` | Canonical life-event ingestion (bearer token, idempotent, max 100 per batch). |
| `ingestExternalDailyItem`, `ingestExternalDailyItemsBatch` | HTTPS | Legacy daily-item ingestion, kept compatible and mirrored into `lifeEvents`. |
| `createSourceIngestionToken`, `revokeSourceIngestionToken` | callable | Owner-only management of source connection tokens (only a hash is stored). |
| `editActivityEntry`, `deleteActivityEntry` | callable | Owner-only edit and delete of a life event. Deletes write a tombstone so re-ingestion does not bring the entry back. |
| `getActivityJournalDetails`, `getActivityMedia` | `POST /api/activity/journal-details`, `GET /api/activity/media` (Firebase ID token as bearer) | Read journal text and photos for the Activity dashboard from the separate `gridlineai` Firebase project (hardcoded in `functions/index.js`) using a second Admin app. |
| `cleanupLifeEventIngestionArtifacts` | scheduled, every 24h | Deletes expired raw-payload audit records and dead letters. |
| `syncCalendarEventToLifeEvents` | Firestore trigger on `lifeCalendars/{calendarId}/events/{eventId}` | Keeps a date-only `calendar_event` life event on each day a main-calendar event covers (`functions/src/calendarLifeEvents.js`), so the event shows in the Activity dashboard's day view and in the gridlineai journal's "Day at a glance". A day deleted or edited in the dashboard stays that way. |
| `carryOngoingCalendarEvents` | scheduled, daily at 00:05 Toronto time | Adds the new day to every ongoing main-calendar event. |
| `markActivityCalendarDays`, `syncActivityCalendar`, `activityCalendar` | Firestore trigger on `lifeEvents`, scheduled every 2 minutes, callable | Keep the separate Google Calendar of activities in line, and turn it on or off ([docs/activity-google-calendar.md](docs/activity-google-calendar.md)). |

The dashboard and the four activity functions are documented in [docs/activity-dashboard.md](docs/activity-dashboard.md). The ingestion design and contract are in [docs/timelefttolive-life-event-platform.md](docs/timelefttolive-life-event-platform.md) and [docs/timelefttolive-life-event-ingestion-phase-1-handoff.md](docs/timelefttolive-life-event-ingestion-phase-1-handoff.md). Those two describe phase 1 only.

## Operational Scripts

The Admin-SDK scripts need Application Default Credentials and an explicit `--project`.

- `npm run backfill:external` only maps a JSON file of records and prints the result; it never writes (see [docs/external-daily-links.md](docs/external-daily-links.md)).
- `npm run backfill:life-events -- --project=ID [--calendar-id=ID]` backfills legacy external items into canonical `lifeEvents`. It is a dry run unless `--apply` is passed.
- `npm run enrich:gridline-journals -- --project=ID` enriches journal life events from their legacy records. It is a dry run unless `--apply` is passed, and `--apply` also requires `--confirm-project=ID`.
- `npm run sync:calendar-life-events -- --project=ID [--calendar-id=ID]` brings every main-calendar event's life events in line, as the trigger does on each write, and removes ones whose event is gone. It is a dry run unless `--apply` is passed.
- `npm run migrate:heights -- --project=ID` copies the children's "Height, <date>" detail rows into `childMeasurements` (owner-only, stable ids, existing ones left alone). It is a dry run unless `--apply` is passed with `--calendar=ID` and `--confirm-project=ID`; `--remove-details` (with `--apply`) then removes only the detail rows whose measurement exists.
- `npm run staging:fixture:create`, `staging:fixture:cleanup` and `staging:smoke-test` only run against the staging project.

## Notes

- Date IDs are stored as local `YYYY-MM-DD` strings to avoid UTC date shifts.
- Events are loaded once per calendar because they color the heatmap.
- Daily entries and attachments load only when a week is opened.
- Storage rules can verify calendar owner/viewer status, but cannot deeply inspect each Firestore attachment visibility before serving a file URL. Owner-only attachment metadata remains hidden from viewers.
