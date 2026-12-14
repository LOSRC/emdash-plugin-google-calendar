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
| `error-403.json` | 403 `rateLimitExceeded` (domain `usageLimits`): Google's rate-limit answer, which the Calendar API sends as 403 as well as 429 | hand-written from docs and convention |
| `error-429.json` | 429 `rateLimitExceeded`: too many requests | hand-written from docs and convention |
