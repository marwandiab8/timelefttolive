# Activities in a Google Calendar of their own

Everything on the Activity page also goes into a separate Google Calendar, **Time Left To Live Activities**, so the
owner's normal calendar stays as it is and anything that can read Google Calendar (Claude on a call, a phone widget) can
answer "what time did I drive to the gym". The app writes it; change or delete an activity in the app, not there.

It is off until the owner turns it on: **Google Calendar** in the calendar view's header, then **Turn on**.

## What goes in

| On the Activity page | In Google Calendar |
| --- | --- |
| A session (drive, sleep, gym, work, home, a place, music) | One event from its start to its end. A drive is named after the place arrived at around its finish: "Drive to Anytime Fitness", "Drive home". |
| Something in progress | "… (in progress)" at its start, one minute long; the same event gets its end when that is recorded. |
| An arrival or departure without its other half | One minute at its time, saying what wasn't recorded. |
| A moment (an arrival, an achievement, a play) | One minute at its time. |
| A main-calendar event's day | An all-day event. |
| A journal entry | "Journal entry" at its time. Its words stay in the app. |
| Photos and files | Left out. |

Events never mark the owner as busy and have no reminders. Turning it on fills in the last 90 days and everything after,
then works back through everything older (see "Older activities"). A change shows within about two minutes.

## How it works

| Piece | Where |
| --- | --- |
| What a day's events should be (pure, built on the page's own sessions and moments) | `src/utils/activityCalendar.js`, copied into `functions/shared` |
| Marks the days a life-event write can change | `markActivityCalendarDays`, a Firestore trigger on `lifeEvents` (us-central1, with the database) |
| Brings marked days in line, newest first, writing only what changed | `syncActivityCalendar`, every 2 minutes, one run at a time, at most 300 writes a run |
| On, off and status, owner only | `activityCalendar`, a callable |
| Google Calendar calls | `functions/src/googleCalendarClient.js` |
| The switch | `src/components/ActivityCalendarManager.jsx` |

State is under `lifeCalendars/{id}`: `activityCalendar/settings`, `activityCalendarDays/{day}` (waiting) and
`activityCalendarItems/{Google event id}` (a hash of what was last written). `settings.firstDay` is how far back the
calendar goes so far. No Firestore rule matches them, so only the
functions can read or write them.

- **Sign-in:** the functions' own service account creates the calendar and shares it, as owner, with the calendar
  owner's verified sign-in address and nobody else. No key or password is stored. Google advises against
  service-account calendars for shared work because their ownership can't be moved; here the calendar is only a copy
  that can be made again.
- **Deleted by hand:** an event deleted in Google Calendar stays deleted until its activity changes. Deleting the whole
  calendar turns this off, with a note in the app; turning it on again makes a new one.
- **Turn off** stops the updates and leaves the calendar.
- **Limits:** if Google asks to slow down, the rest waits for the next run.

### Older activities

Once nothing recent is waiting, `syncActivityCalendar` works back from `settings.firstDay` a week at a time, newest
first, every half hour, with at most 150 writes each time: about 7,000 events a day, so roughly a week for 50,000 life
events. Google limits how many events an account may create "in a short period" and doesn't publish the number for
ordinary accounts, and going over it could hold up the live updates too, so this is deliberately slow. If Google does ask to slow
down, the history waits six hours. An empty stretch is jumped over, and `settings.historyDone` marks the end. It starts
by itself for a calendar that was turned on before this existed. The **Google Calendar** window in the app says how far
back it goes. Turning it off and on again goes over everything once more but writes only what changed.

## One-time setup

1. Turn on the Google Calendar API for the project (or use the button on
   <https://console.cloud.google.com/apis/library/calendar-json.googleapis.com?project=timelefttolive>):
   ```
   gcloud services enable calendar-json.googleapis.com --project timelefttolive
   ```
2. From an up-to-date `main`, deploy these three functions and hosting, and nothing else:
   ```
   npm ci && npm --prefix functions ci
   npm run build
   firebase deploy --only functions:markActivityCalendarDays,functions:syncActivityCalendar,functions:activityCalendar --project timelefttolive
   firebase deploy --only hosting --project timelefttolive
   ```
   The first deploy creates a Cloud Scheduler job. Firestore rules and indexes are unchanged.
3. In the app: **Google Calendar**, **Turn on**, then **Add it to my Google Calendar** (Google also emails that link).

## Tests

`src/utils/activityCalendar.test.js`, `src/components/ActivityCalendarManager.test.jsx` and
`functions/src/activityCalendar.test.js` (the sync against stand-ins for Firestore and Google Calendar). The real Google
Calendar is not called in tests, so check the first run after deploying: `firebase functions:log --only syncActivityCalendar`.
