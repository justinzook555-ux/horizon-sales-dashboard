import type { SummaryInput, SummaryResult } from "./types";

/**
 * The free "Last email" summary (the maintainer's decision, 17 December
 * 2026: no paid service). It shows the sentence or two of the newest
 * message that carry its point, in the writer's own words, e.g.
 *
 *   Pat wrote: “Can you hold the price until March? We'd also like delivery included.”
 *
 * Greetings, sign-offs, signatures, disclaimers and pleasantries ("Hope you
 * are well", "Let me know if you have any questions") are left out. When
 * the message is long, a question or a sentence with a price, size, date or
 * order detail is preferred. Nothing is sent to any outside service.
 */
export const EXCERPT_MODEL = "excerpt";
/** Longest excerpt shown, so lines stay short. */
export const EXCERPT_MAX_CHARS = 200;

/** Everything from one of these lines down is a signature, a disclaimer or an app footer. */
const CUT_AT = [
  /^-- ?$/,
  /^_{3,}/,
  /^sent from (my|the)\b/i,
  /^get outlook for\b/i,
  /^(confidentiality|privacy) notice\b/i,
  /^this (e-?mail|message)\b.*\b(confidential|intended (only |solely )?for)\b/i,
  /^disclaimer\b/i,
];
const SIGN_OFF =
  /^(thanks?|thank you|thx|many thanks|best|all the best|best regards|best wishes|kind regards|warm regards|warmly|regards|sincerely|cheers|respectfully|talk soon|take care|god bless|blessings)( (so much|again|very much|in advance))?[\s,!.\-–—]*$/i;
const WORD = "[\\p{L}'’.-]+";
const GREETING = `(hi|hello|hey|hiya|dear|greetings|good (morning|afternoon|evening))`;
/** "Hi Pat," / "Good morning!" on a line of its own. */
const GREETING_LINE = new RegExp(`^${GREETING}( (there|all|everyone|team|${WORD})){0,3}\\s*[,!:.]?$`, "iu");
/** "Hi Pat, can you…" at the start of a line. */
const GREETING_START = new RegExp(`^${GREETING}( ${WORD}){0,3}\\s*[,!:]\\s+`, "iu");
/** "Pat," on a line of its own. */
const NAME_LINE = /^\p{Lu}[\p{L}'’-]+( \p{Lu}[\p{L}'’-]+)?,$/u;

/** Sentences that say nothing about the sale (checked without their end punctuation). */
const FILLER = [
  /^(i )?hope (you|this|that|all|everything|your|the)\b/i,
  /^(i )?trust (you|this|all)\b.*\bwell\b/i,
  /^(thanks?|thank you)( (so|very) much| again)?( for (reaching out|contacting (us|me)|getting back( to me)?|your (e-?mail|message|interest|inquiry|time|patience|reply|response|help|business|call)|the (quick |fast |prompt )?(reply|response|update|info|information|call|e-?mail)))?$/i,
  /^(please )?(let me know|feel free|don'?t hesitate|do not hesitate)\b.*\b(questions?|concerns?|anything else|help)\b/i,
  /^(it was |was )?(great|nice|good|a pleasure) (talking|speaking|chatting|meeting) (to|with) you\b/i,
  /^have a (great|good|nice|wonderful|blessed) (day|weekend|week|evening|one|holiday|christmas)$/i,
  /^(i'?m |i am |we'?re |we are )?looking forward to (hearing (back )?from you|your (reply|response)|working with you|talking (to|with) you)$/i,
  /^how (are you|have you been|is your (day|week))\b/i,
  /^(merry christmas|happy (holidays|new year|thanksgiving))\b/i,
];

/** Words that usually carry the point of a sales email. */
const POINT =
  /\b(price|pricing|cost|quote|quoted|estimate|deliver(y|ed)?|order(ed)?|deposit|permit|financ(e|ing)|rent[- ]to[- ]own|size|siding|roof|doors?|windows?|loft|lean[- ]?to|porch|overhang|install(ed|ation)?|site|pad|level|schedule[d]?|appointment|call|decided?|wait|ready|signed?|contract|invoice|payment|pay|budget|discount|warranty|drawing|layout|3-?d|color|colour|cancel)\b/i;

function score(s: string): number {
  let n = 0;
  if (s.includes("?")) n += 3;
  if (/\$\s?\d/.test(s)) n += 3;
  if (/\d/.test(s)) n += 1;
  if (POINT.test(s)) n += 2;
  if (s.length > 220) n -= 2;
  return n;
}

/** The message's lines without greeting, signature or footer, joined into running text. */
function body(text: string): string {
  const lines = text
    .replace(/\[(image|cid):[^\]]*\]/gi, " ")
    .replace(/<mailto:[^>]*>/gi, "")
    .replace(/<?https?:\/\/[^\s>]+>?/gi, "(link)")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim());
  const kept: string[] = [];
  for (const line of lines) {
    if (!line) {
      if (kept.length && kept.at(-1) !== "") kept.push("");
      continue;
    }
    if (CUT_AT.some((r) => r.test(line))) break;
    const content = kept.some((l) => l !== "");
    if (SIGN_OFF.test(line)) {
      // "Thanks!" as the whole message is still what was said; "Thanks," is just the sign-off.
      if (!content && !line.endsWith(",")) kept.push(line);
      break;
    }
    if (!content && (GREETING_LINE.test(line) || NAME_LINE.test(line))) continue;
    kept.push(content ? line : line.replace(GREETING_START, ""));
  }
  // Join wrapped lines; a line without end punctuation followed by a capitalised one, or a blank line, ends a sentence.
  let out = "";
  for (let i = 0; i < kept.length; i++) {
    const line = kept[i];
    if (!line) continue;
    if (out) {
      const ends = /[.!?:;,]$/.test(out);
      const blankBefore = kept[i - 1] === "";
      out += !ends && (blankBefore || /^[\p{Lu}\d$]/u.test(line)) ? `. ${line}` : ` ${line}`;
    } else out = line;
  }
  return out.trim();
}

function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+(?=[\p{Lu}\d"“$(])/u)
    .map((s) => s.trim())
    .filter((s) => /\p{L}/u.test(s));
}

const isFiller = (s: string) => FILLER.some((r) => r.test(s.replace(/[\s.!?]+$/, "")));

function shorten(s: string): string {
  if (s.length <= EXCERPT_MAX_CHARS) return s;
  const cut = s.slice(0, EXCERPT_MAX_CHARS - 1);
  const atWord = cut.slice(0, Math.max(cut.lastIndexOf(" "), EXCERPT_MAX_CHARS * 0.6));
  return `${atWord.replace(/[\s,;:.-]+$/, "")}…`;
}

/** The sentence or two that carry the point, in the order they were written. */
export function keySentences(text: string): string | null {
  const all = sentences(body(text));
  if (!all.length) return null;
  const real = all.filter((s) => !isFiller(s));
  const pool = real.length ? real : all.slice(0, 1);
  const joined = pool.join(" ");
  if (joined.length <= EXCERPT_MAX_CHARS) return joined;

  let best = 0;
  for (let i = 1; i < pool.length; i++) if (score(pool[i]) > score(pool[best])) best = i;
  const picked = new Set([best]);
  const fits = (i: number) => [...picked, i].reduce((n, j) => n + pool[j].length + 1, 0) <= EXCERPT_MAX_CHARS;
  // Add the opening sentence (it usually sets the scene), else the one after the best.
  if (best !== 0 && fits(0)) picked.add(0);
  else if (best + 1 < pool.length && fits(best + 1)) picked.add(best + 1);
  return shorten(
    [...picked]
      .sort((a, b) => a - b)
      .map((i) => pool[i])
      .join(" "),
  );
}

const TITLE = /^(mr|mrs|ms|miss|dr)\.?$/i;
const COMPANY =
  /\b(llc|inc|co|corp|company|farms?|ranch|stables?|church|school|township|construction|contracting|builders?|services|equine|acres|properties|enterprises|group|associates|trust|estate|club|center|centre|academy|university|county|city|of|and)\b|&/i;

/** "JOHN" and "john" become "John"; "McKenzie" stays as written. */
const cap = (w: string) => (w === w.toUpperCase() || w === w.toLowerCase() ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w);

/** "Pat" from "Pat Morgan"; null for a company, an unknown caller or a single word. */
export function personFirstName(name: string): string | null {
  const n = name.trim();
  if (!n || /\d/.test(n) || /^unknown\b/i.test(n) || COMPANY.test(n)) return null;
  const words = n.split(/\s+/);
  if (words.length < 2 || words.length > 4 || TITLE.test(words[0])) return null;
  if (!words.every((w) => /^[\p{L}'’.-]+$/u.test(w))) return null;
  return cap(words[0].replace(/\./g, ""));
}

function writer(input: SummaryInput): string | null {
  if (input.kind === "call_notes") return null;
  if (input.kind === "email_inbound") return personFirstName(input.customerName) ?? "The customer";
  const first = input.repName.trim().split(/\s+/)[0] ?? "";
  return !first || /^a$/i.test(first) ? "Horizon" : cap(first);
}

export function excerptSummary(input: SummaryInput): SummaryResult {
  const said = keySentences(input.text);
  if (!said) return { status: "no_text" };
  const who = writer(input);
  return { status: "done", summary: who ? `${who} wrote: “${said}”` : `“${said}”`, model: EXCERPT_MODEL };
}
