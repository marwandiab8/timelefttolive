# Prompt: deploy the activity calendar

For Claude Code on the ThinkPad, in this repository. Written 2027-01-01, after PR #29 was merged.

---

Put the activity calendar live on `timelefttolive`. It is built, tested and merged; the design and setup are in
`docs/activity-google-calendar.md`. Nothing in the real Google Calendar has been called yet.

1. `git switch main && git pull`. Stop and tell me if there is uncommitted work here.
2. Turn on the Google Calendar API for the project:
   `gcloud services enable calendar-json.googleapis.com --project timelefttolive`.
   If `gcloud` isn't signed in, give me this link to press Enable on and wait:
   <https://console.cloud.google.com/apis/library/calendar-json.googleapis.com?project=timelefttolive>
3. `npm ci && npm --prefix functions ci`, then `npm run test:functions` and `npm run build`.
4. Deploy only these, in this order:
   - `firebase deploy --only functions:markActivityCalendarDays,functions:syncActivityCalendar,functions:activityCalendar --project timelefttolive`
   - `firebase deploy --only hosting --project timelefttolive`
   A brand-new Firestore trigger can fail the first time while Google sets up its permissions; wait a few minutes and
   deploy that function again.
5. Ask me to open the app, press **Google Calendar**, then **Turn on**, and tell you which address it says it is shared
   with. It should be marwandiab8@gmail.com, the account Claude reads my calendar from. If it is another one, stop and
   tell me.
6. Watch `firebase functions:log --only syncActivityCalendar --project timelefttolive` until the waiting days run out
   (90 days at up to 300 events every two minutes). Fix what fails on a branch with a test, and push it.
7. Compare today's events in "Time Left To Live Activities" with today on the Activity page, and check that a drive
   reads like "Drive to Anytime Fitness" with the right times.
8. Move the "To deploy" entry in `TODO.md` to a "Deployed" one with the commit, push it, and report the session to the
   Developer Dashboard as `AGENTS.md` says, covering the build (PR #29) and the deploy.
