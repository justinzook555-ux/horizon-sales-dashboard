/**
 * The newest message in an email's text, without the earlier messages it
 * quotes ("On Tue, Dec 3 … wrote:", Outlook's "From: … Sent: …" block,
 * "> " lines). Only this part is summarized: the quoted history is older
 * conversation that has its own Salesforce records.
 *
 * Plain text in, plain text out. No network, no secrets: safe to test.
 */

/** Longest text sent to be summarized. A single message is rarely this long; past it, the start of the message is used. */
export const MAX_MESSAGE_CHARS = 8000;

const CUTS: RegExp[] = [
  // Gmail, Apple Mail: "On Tue, Dec 3, 2026 at 6:03 AM Pat Morgan <s@example.com> wrote:" (sometimes wrapped onto a second line).
  /^[ \t]*On\b[^\n]{0,300}(?:\n[^\n]{0,300})?\bwrote:[ \t]*$/m,
  // "-----Original Message-----", "---------- Forwarded message ---------"
  /^[ \t]*-{2,}[ \t]*(?:Original|Forwarded) Message[ \t]*-{2,}/im,
  // Outlook's separator line before the quoted header.
  /^[ \t]*_{8,}[ \t]*$/m,
  // Outlook's quoted header: "From: …" followed within a few lines by "Sent:" or "Date:".
  /^[ \t]*\*?From:\*?[ \t][^\n]*\n(?:[^\n]*\n){0,3}?[ \t]*\*?(?:Sent|Date):\*?[ \t]/im,
  // Lines quoted with ">".
  /^[ \t]*>/m,
];

/**
 * A task logged from Outlook keeps the email in its Comments with a header
 * ("To: …", "CC: …", "Subject: …", "Body:"). Keep what follows "Body:".
 */
function withoutLoggedHeader(text: string): string {
  const m = /^[ \t]*Body:[ \t]*$/m.exec(text);
  if (m && m.index < 1500) return text.slice(m.index + m[0].length);
  return text;
}

export function latestMessage(raw: string | null | undefined): string {
  if (!raw) return "";
  let text = raw.replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ");
  text = withoutLoggedHeader(text);
  let end = text.length;
  for (const re of CUTS) {
    const m = re.exec(text);
    if (m && m.index < end) end = m.index;
  }
  text = text
    .slice(0, end)
    .replace(/\[cid:[^\]]*\]/gi, "") // inline image placeholders
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text.length > MAX_MESSAGE_CHARS ? text.slice(0, MAX_MESSAGE_CHARS) : text;
}
