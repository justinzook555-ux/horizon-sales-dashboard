/** Numbers already cleaned up (by text as written); emptied when full, so it never grows without limit. */
const cleaned = new Map<string, string | null>();
const MAX_CLEANED = 100_000;

/**
 * Phone numbers, compared as 10-digit North American numbers.
 *
 * RingCentral writes the number dialed (or the caller's number) on each call
 * task, and Salesforce keeps phone numbers on leads, contacts and accounts,
 * each in whatever format someone typed. To compare them, every number is
 * reduced to its 10 digits: punctuation, a leading country code 1 and any
 * extension are dropped. Anything that isn't a valid North American number
 * (too short, international, area code starting 0 or 1, one digit repeated)
 * is ignored rather than guessed.
 */
export function normalizePhone(v: unknown): string | null {
  if (typeof v !== "string") return cleanPhone(v);
  // The same numbers come up again and again (every call to a customer), so each is cleaned up once.
  const known = cleaned.get(v);
  if (known !== undefined) return known;
  if (cleaned.size >= MAX_CLEANED) cleaned.clear();
  const p = cleanPhone(v);
  cleaned.set(v, p);
  return p;
}

function cleanPhone(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;
  // Drop an extension: "x12", "ext. 12", "extension 12", "#12".
  const main = s.split(/\s*(?:ext\.?|extension|x|#)\s*\d/i)[0];
  let digits = main.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  if (digits.length !== 10) return null;
  // North American area codes and exchanges never start with 0 or 1.
  if (digits[0] === "0" || digits[0] === "1" || digits[3] === "0" || digits[3] === "1") return null;
  if (/^(\d)\1{9}$/.test(digits)) return null;
  return digits;
}

/** The distinct valid numbers among several phone fields, in order. */
export function phonesFrom(values: unknown[]): string[] {
  const out: string[] = [];
  for (const v of values) {
    const p = normalizePhone(v);
    if (p && !out.includes(p)) out.push(p);
  }
  return out;
}

/** "7175551234" → "(717) 555-1234" for display. */
export function formatPhone(p: string | null | undefined): string | null {
  const n = normalizePhone(p);
  return n ? `(${n.slice(0, 3)}) ${n.slice(3, 6)}-${n.slice(6)}` : (p ?? null);
}
