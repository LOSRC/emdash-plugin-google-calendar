# Recorded Google responses

These stand in for Google's answers in the real-client tests. Most were **recorded from the real API on
2026-12-14**, by running the package's own `createGoogleCalendarClient` against the development calendar
with a development service account, then scrubbed. The rest are hand-written from Google's documentation,
because Google cannot be made to give them on demand.

Scrubbing: the calendar ID became `calendar-id@group.calendar.google.com` (also inside each `htmlLink`'s
`eid`, which is base64 of the event ID and calendar ID); every creator email became
`organizer@example.com`; the access token became `"REDACTED"`. Event IDs, etags and everything else are
as Google sent them (the JSON is re-indented, nothing more). Do not record a new fixture without
scrubbing it the same way: no key, token or real calendar ID belongs in this repository.

| file | what it is | provenance |
| --- | --- | --- |
| `token-ok.json` | 200 from `https://oauth2.googleapis.com/token`, `access_token` replaced by `REDACTED` | recorded 2026-12-14 |
| `events-single-page.json` | 200 from events.list for 2026-12-14 to 2 weeks on: one page of 13 timed instances of repeating classes (`recurringEventId`, `originalStartTime`), HTML descriptions with links, `Z` times in winter, one title with a leading space, one single event with no `recurringEventId`. No `nextSyncToken` (Google omits it with `orderBy=startTime`) | recorded 2026-12-14 |
| `events-multi-page-1.json`, `-2.json`, `-3.json` | the same 14-day pull asked with `maxResults=5`: pages of 5, 5 and 3 events; the first two carry a `nextPageToken`, the last none | recorded 2026-12-14 |
| `events-clock-change-page-1.json`, `-2.json` | events.list for 2027-03-27 to 2027-03-30 with `maxResults=3`: 3 events and a `nextPageToken`, then 1. Spans the clock change on 2027-03-28: `Z` before it, `+01:00` after | recorded 2026-12-14 |
| `error-404.json` | 404 `notFound` for a calendar ID that does not exist (also what Google answers for a real calendar not shared with the service account) | recorded 2026-12-14 |
| `events-edge-cases.json` | 200 from events.list: a timed event with an HTML description, an all-day event, an event with no title or location. The development calendar has none of these | hand-written from docs |
| `error-403.json` | 403 `forbidden` (domain `global`): the service account may not read the calendar. Google answers 404, not 403, for a calendar that is not shared, so this could not be obtained | hand-written from docs and convention |
| `error-403-rate-limit.json` | 403 `rateLimitExceeded` (domain `usageLimits`): Google's rate-limit answer, which the Calendar API sends as 403 as well as 429 | hand-written from docs and convention |
| `error-429.json` | 429 `rateLimitExceeded`: too many requests | hand-written from docs and convention |
