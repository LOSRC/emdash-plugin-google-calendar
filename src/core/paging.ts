/** One page of results: its items, and the token for the next page when there is one. */
export interface Page<T> {
  items: T[];
  nextPageToken?: string;
}

/** More pages than this is a loop, not a calendar: 100 pages is 25,000 events at Google's default size. */
export const MAX_PAGES = 100;

/**
 * Follow `nextPageToken` from the first page to the last and return every item in order. Loops on the
 * token, never on the item count (a page may hold fewer than the page size and still not be the last).
 * Throws `onLoop` rather than looping for ever when the same token comes back or the pages never end.
 */
export async function collectPages<T>(fetchPage: (pageToken: string | undefined) => Promise<Page<T>>, onLoop: (message: string) => Error): Promise<T[]> {
  const items: T[] = [];
  const seen = new Set<string>();
  let token: string | undefined;
  for (let pages = 1; ; pages++) {
    const page = await fetchPage(token);
    items.push(...page.items);
    if (!page.nextPageToken) return items;
    if (seen.has(page.nextPageToken)) throw onLoop('Google handed back a page token it had already given.');
    if (pages >= MAX_PAGES) throw onLoop(`Google Calendar has more than ${MAX_PAGES} pages of events.`);
    seen.add(page.nextPageToken);
    token = page.nextPageToken;
  }
}
