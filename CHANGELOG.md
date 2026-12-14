# Changelog

## Unreleased

- First pull: service-account sign-in (RS256 with WebCrypto), events.list from now to the configured days ahead with repeating events expanded, the normalised copy and the last-success time in plugin storage, `getUpcomingEvents()` for the site, an admin-only "pull now" route, and the cron task registered on activation.
- Failures: a failed pull (403, 404, 429, network, bad key or an answer that is not an events list) keeps the last good copy, counts consecutive failures and keeps the latest error in storage; at `failureThresholdEnv` failures in a row one alert email goes to `alertEmailEnv` through the site's email provider, skipped (and logged) when there is none. A success resets the count.
- Cache refresh: purges the plugin's own tag, `EVENTS_CACHE_TAG` (`google-calendar-events`), when a pull changes the stored events (an event finishing counts) and at each midnight in the configured time zone, even while Google is failing. A failed purge (a throw or `{ success: false }`) sets a purge-pending marker that every later run retries, without touching the stored copy. The cron registration is checked on every run and every "pull now" and restored when missing or when the interval no longer matches. New `purge` hook for tests.
