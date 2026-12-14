/**
 * Google may hold HTML in an event's description (`<b>`, `<br>`, `<ul><li>`, links, entities). There is
 * no DOM in a Worker, so this is a small stripper, not a sanitiser: what comes out is plain text, and
 * it may still contain `<` and `&` (a decoded `&lt;script&gt;` is the text `<script>`). It must be
 * escaped when it is rendered (Astro's `{}` does) and never put in `set:html` or any other markup sink.
 */

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  pound: '£',
  euro: '€',
  copy: '©',
};

/** Each `&...;` is decoded once, in one pass, so `&amp;lt;` becomes `&lt;` and not `<`. Unknown or invalid ones stay as written. */
function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]*));/g, (whole, decimal?: string, hex?: string, name?: string) => {
    if (name !== undefined) return NAMED_ENTITIES[name] ?? whole;
    const code = decimal !== undefined ? Number(decimal) : parseInt(hex!, 16);
    const valid = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
    return valid ? String.fromCodePoint(code) : whole;
  });
}

const LINK = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
const HREF = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

/** Text kept through the tag and entity passes that follow: the characters they would touch are written as entities. */
const asEntities = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * `<a href="U">T</a>` becomes `T (U)`, or just `U` when T is empty or the same as U (a mail link whose
 * text is the bare address stays that address). Only http, https and mailto addresses are kept: for any
 * other (`javascript:`, `data:`, a relative path, an anchor) or none, the link is its text alone.
 */
function linkAsText(attributes: string, inner: string): string {
  const match = HREF.exec(attributes);
  const text = decodeEntities(inner.replace(/<\/?[a-zA-Z][^>]*>|<[!?][^>]*>/g, '')).replace(/\s+/g, ' ').trim();
  const address = decodeEntities((match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim());
  if (!/^(?:https?:\/\/|mailto:)/i.test(address)) return asEntities(text);
  if (text === '') return asEntities(address);
  if (text === address || text === address.replace(/^mailto:/i, '')) return asEntities(text);
  return asEntities(`${text} (${address})`);
}

/**
 * An event description as plain text. Line breaks are kept (`<br>`, the end of a paragraph, list item
 * or heading, and the text's own); every tag is dropped; a link shows its text and then its address in brackets (see {@link linkAsText}), and the whole content of
 * `<script>` and `<style>`; entities are decoded; runs of spaces collapse and the ends are trimmed. A `<`
 * with no closing `>` is not a tag and stays as text (`if a<b then`).
 */
export function htmlToText(html: string): string {
  const text = html
    .replace(/\r\n?/g, '\n')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<(script|style)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
    .replace(LINK, (_whole, attributes: string, inner: string) => linkAsText(attributes, inner))
    .replace(/<br\b[^>]*>/gi, '\n')
    .replace(/<\/p\s*>/gi, '\n\n')
    .replace(/<\/(?:div|li|tr|h[1-6]|blockquote)\s*>/gi, '\n')
    .replace(/<\/?[a-zA-Z][^>]*>|<[!?][^>]*>/g, '');
  return decodeEntities(text)
    .replace(/[^\S\n]+/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
