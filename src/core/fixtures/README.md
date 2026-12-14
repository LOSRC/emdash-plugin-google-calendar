# Recorded Google responses

These stand in for Google's answers in the real-client tests. **Every file here is hand-written from
Google's documentation** (events.list, the service-account token flow and the Calendar errors guide),
not recorded from the real API. When a service account and a development calendar exist, replace each
with a scrubbed recording (emails, calendar IDs, tokens and event IDs changed) and change its line below
to "recorded from the real API on <date>".

| file | what it is | provenance |
| --- | --- | --- |
| `token-ok.json` | 200 from `https://oauth2.googleapis.com/token` | hand-written from docs |
| `events-single-page.json` | 200 from events.list: one page, no `nextPageToken`, a timed event, an all-day event, a repeating-event instance, an event with no title or location | hand-written from docs |
| `error-404.json` | 404 `notFound`: the calendar is not shared with the service account | hand-written from docs and convention |
| `error-403.json` | 403 `forbidden` (domain `global`): the service account may not read the calendar | hand-written from docs and convention |
| `error-403-rate-limit.json` | 403 `rateLimitExceeded` (domain `usageLimits`): Google's rate-limit answer, which the Calendar API sends as 403 as well as 429 | hand-written from docs and convention |
| `error-429.json` | 429 `rateLimitExceeded`: too many requests | hand-written from docs and convention |
| `events-multi-page-1.json` | 200 from events.list: the first of two pages, with a `nextPageToken`, a weekly-class instance (`recurringEventId`, `originalStartTime`) on the Monday before the March clock change and a two-day all-day event | hand-written from docs |
| `events-multi-page-2.json` | 200 from events.list: the last page (a `nextSyncToken`, no `nextPageToken`), the next Monday's instance of the same class, after the clock change, with the `+01:00` offset Google gives it | hand-written from docs |
