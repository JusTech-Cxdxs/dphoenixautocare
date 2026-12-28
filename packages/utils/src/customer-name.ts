/**
 * How a customer's name is written, in one place (Phase 2).
 *
 *   customerName(c, reveal)   the name as one screen shows it: "Chief Okafor".
 *                             A private (VIP) customer shows as "Private client P-0007"
 *                             unless `reveal` is true (the viewer holds customer.private.view).
 *   salutation(c)             how a message opens: "Dear Chief Okafor," or, with no title, "Hello Tolani,".
 *
 * Pure: safe in server code, client code, emails and tests. Every place that
 * writes a customer's name goes through here, so a title is never hand-joined
 * to a name and a private customer's name is never written raw
 * (apps/portal/tests/customer-name-source.test.ts reads the source to check).
 */

/** Suggested titles (the field also takes any text typed in). */
export const CUSTOMER_TITLES: readonly string[] = [
  'Mr', 'Mrs', 'Miss', 'Ms', 'Dr', 'Prof', 'Engr', 'Arc', 'Barr', 'Chief', 'Alhaji', 'Alhaja', 'Pastor', 'Rev', 'Rev Fr', 'Imam', 'Hon', 'Sen', 'Gen', 'Col', 'Capt', 'HRH',
];

export const TITLE_MAX = 20;

/** A title as typed, tidied: single spaces, no stray punctuation at the ends, at most TITLE_MAX characters; null when empty. */
export function cleanTitle(raw: string | null | undefined): string | null {
  const t = (raw ?? '').replace(/\s+/g, ' ').replace(/^[\s.,;:-]+|[\s.,;:-]+$/g, '').slice(0, TITLE_MAX).trim();
  return t ? t : null;
}

/** What a name is written from, loosely: for the real name, as the customer would write it. */
export type CustomerNameParts = {
  title?: string | null;
  fullName?: string | null;
};

/**
 * What a screen needs to write a customer's name: all four fields, so a query that leaves one out
 * (the privacy flag above all) does not compile, and a private customer's name can never be
 * written from a record that did not say whether the customer is private.
 */
export type CustomerNameFields = {
  title: string | null;
  fullName: string;
  isPrivate: boolean;
  privateNumber: number | null;
};

/** "P-0007": the private customer's number, four digits at least. */
export function privateRef(privateNumber: number | null | undefined): string | null {
  return privateNumber && privateNumber > 0 ? `P-${String(privateNumber).padStart(4, '0')}` : null;
}

/** "Private client P-0007" (just "Private client" when the number is not known). */
export function privateLabel(privateNumber: number | null | undefined): string {
  const ref = privateRef(privateNumber);
  return ref ? `Private client ${ref}` : 'Private client';
}

/** The title and the name, as the customer would write them: "Chief Okafor". No privacy rule: for the record's own owner and for messages to the customer. */
export function titledName(c: CustomerNameParts): string {
  const name = (c.fullName ?? '').trim();
  const title = cleanTitle(c.title);
  if (!title) return name;
  if (!name) return title;
  // A name that already starts with its title ("Dr Ada Obi" typed whole) is not given it twice.
  return name.toLowerCase().startsWith(`${title.toLowerCase()} `) ? name : `${title} ${name}`;
}

/** Whether this customer is to be hidden from a viewer who may not see private customers. */
export function isHidden(c: { isPrivate: boolean }, reveal: boolean): boolean {
  return c.isPrivate && !reveal;
}

/** The customer's name for a screen or a printed page. `reveal`: the viewer may see private customers. */
export function customerName(c: CustomerNameFields, reveal: boolean): string {
  return isHidden(c, reveal) ? privateLabel(c.privateNumber) : titledName(c);
}

/** The customer's name for text kept for staff (notifications, history, audit labels): the private label always, whoever reads it later. */
export function customerNameForStaffText(c: CustomerNameFields): string {
  return customerName(c, false);
}

/** The last word of a name: the surname in "Chiedu Okafor". */
function lastWord(fullName: string): string {
  const w = fullName.trim().split(/\s+/);
  return w[w.length - 1] ?? '';
}
function firstWord(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] ?? '';
}

/**
 * How a message to the customer opens. With a title: "Dear Chief Okafor,"
 * (title and surname). Without: "Hello Tolani," (first name). An organisation
 * is greeted by its name ("Hello Dangote Transport,"), or by its contact
 * person when one is given. Never empty: "Hello,".
 */
export function salutation(c: { title?: string | null; fullName?: string | null; organisation?: boolean | null }): string {
  const name = (c.fullName ?? '').trim();
  if (!name) return 'Hello,';
  if (c.organisation) return `Hello ${name},`;
  const title = cleanTitle(c.title);
  if (title) return `Dear ${title} ${lastWord(name)},`;
  return `Hello ${firstWord(name)},`;
}

/**
 * Characters that show nothing: format and control characters, the default-ignorable ones (zero-width spaces and
 * joiners, the soft hyphen, variation selectors, the combining grapheme joiner, the Hangul fillers U+115F, U+1160,
 * U+3164 and U+FFA0) and the blank Braille pattern U+2800.
 */
const SHOWS_NOTHING = /[\p{Cf}\p{Cc}\p{Default_Ignorable_Code_Point}\u2800]/gu;

/**
 * Typed text as it reads: the characters that show nothing taken out, spaces collapsed, trimmed and capped. Blank
 * ('') unless at least one letter or digit is left, so a reason or a name that only looks written is refused as empty.
 */
export function visibleText(raw: unknown, max = 10_000): string {
  const v = String(raw ?? '').replace(SHOWS_NOTHING, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();
  return /[\p{L}\p{N}]/u.test(v) ? v : '';
}

/** The zero-width space, the soft hyphen, the byte-order mark and control characters (not tab or line breaks) taken out, leaving no space. */
export function withoutStrayMarks(raw: unknown): string {
  return String(raw ?? '').replace(/[\u200B\u00AD\uFEFF]|[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

/**
 * What the person typed, kept as typed: the blank check is visibleText's (a name or reason that only looks written
 * is ''), but the text saved is the person's own, trimmed with its spaces collapsed. Only characters that never
 * belong inside a word are taken out, without leaving a space: the zero-width space (U+200B), the soft hyphen
 * (U+00AD), the byte-order mark (U+FEFF) and control characters. Joiners (U+200C, U+200D, U+2060) and variation
 * selectors are never touched: joined emoji, the red heart's colour, Persian and Hindi words stay as written.
 */
export function typedText(raw: unknown, max = 10_000): string {
  if (!visibleText(raw, max)) return '';
  const v = withoutStrayMarks(raw).replace(/\s+/g, ' ').trim();
  // Capped by whole characters (code points), so a surrogate pair is never cut in half.
  const capped = Array.from(v).slice(0, max).join('').trim();
  return capped;
}
