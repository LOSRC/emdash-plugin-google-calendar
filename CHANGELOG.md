# Changelog

## Unreleased

- First pull: service-account sign-in (RS256 with WebCrypto), events.list from now to the configured days ahead with repeating events expanded, the normalised copy and the last-success time in plugin storage, `getUpcomingEvents()` for the site, an admin-only "pull now" route, and the cron task registered on activation.
- Failures: a failed pull (403, 404, 429, network, bad key or an answer that is not an events list) keeps the last good copy, counts consecutive failures and keeps the latest error in storage; at `failureThresholdEnv` failures in a row one alert email goes to `alertEmailEnv` through the site's email provider, skipped (and logged) when there is none. A success resets the count. A pull that cannot start because a setting is missing or invalid, or because the plugin has no network access, counts and alerts the same way; the threshold and the alert address are read on their own, so a missing time zone cannot hide the alert. A failed pull whose stored copy cannot be read writes nothing, so the last good copy survives. The alert goes when the count reaches the threshold from below.
- Cache refresh: purges the plugin's own tag, `EVENTS_CACHE_TAG` (`google-calendar-events`), when a pull changes the stored events (an event finishing counts) and at each midnight in the configured time zone, even while Google is failing. A failed purge (a throw or `{ success: false }`) sets a purge-pending marker that every later run retries, without touching the stored copy. The cron registration is checked on every run and every "pull now" and restored when missing or when the interval no longer matches. New `purge` hook for tests.
- Every page of events.list is followed (`nextPageToken`, `maxResults` 250); a failure on any page fails the pull and keeps the last good copy.
- Timed events are stored as ISO times with the configured zone's offset at that moment, correct either side of a clock change. All-day events keep their dates and Google's exclusive end.
- HTML in descriptions is stripped to plain text. The result is text, not safe markup: render it escaped, never with `set:html`. A `<` with no closing `>` stays as text.
- The pull interval must divide the hour (1, 2, 3, 4, 5, 6, 10, 12, 15, 20 or 30 minutes); any other value falls back to 15.
- The default for days ahead is 14.
- For tests: the in-memory calendar takes a `pageSize` and `failNextWith(error, afterPages)`; `core` also exports `htmlToText` and `inTimeZone`.
