# Changelog

## Unreleased

- First pull: service-account sign-in (RS256 with WebCrypto), events.list from now to the configured days ahead with repeating events expanded, the normalised copy and the last-success time in plugin storage, `getUpcomingEvents()` for the site, an admin-only "pull now" route, and the cron task registered on activation.
- Cache refresh: purges the plugin's own tag, `EVENTS_CACHE_TAG` (`google-calendar-events`), when a pull changes the stored events (an event finishing counts) and at each midnight in the configured time zone, even while Google is failing. A failed purge (a throw or `{ success: false }`) sets a purge-pending marker that every later run retries, without touching the stored copy. The cron registration is checked on every run and every "pull now" and restored when missing or when the interval no longer matches. New `purge` hook for tests.
