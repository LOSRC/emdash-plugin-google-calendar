# Changelog

## Unreleased

- First pull: service-account sign-in (RS256 with WebCrypto), events.list from now to the configured days ahead with repeating events expanded, the normalised copy and the last-success time in plugin storage, `getUpcomingEvents()` for the site, an admin-only "pull now" route, and the cron task registered on activation.
- Failures: a failed pull (403, 404, 429, network, bad key or an answer that is not an events list) keeps the last good copy, counts consecutive failures and keeps the latest error in storage; at `failureThresholdEnv` failures in a row one alert email goes to `alertEmailEnv` through the site's email provider, skipped (and logged) when there is none. A success resets the count.
- Every page of events.list is followed (`nextPageToken`, `maxResults` 250); a failure on any page fails the pull and keeps the last good copy.
- Timed events are stored as ISO times with the configured zone's offset at that moment, correct either side of a clock change. All-day events keep their dates and Google's exclusive end.
- HTML in descriptions is stripped to plain text.
- The default for days ahead is 14 (it was 60).
- For tests: the in-memory calendar takes a `pageSize` and `failNextWith(error, afterPages)`; `core` also exports `htmlToText` and `inTimeZone`.
