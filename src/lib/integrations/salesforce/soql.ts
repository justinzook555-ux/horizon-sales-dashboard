/** Small SOQL and record helpers (no network, no settings). */

export interface SalesforceRecord {
  Id: string;
  [field: string]: unknown;
}

/** Read a possibly dotted field ("Account.Name") from a record. */
export function readField(r: SalesforceRecord, path: string | null): unknown {
  if (!path) return null;
  let cur: unknown = r;
  for (const part of path.split(".")) {
    if (cur === null || cur === undefined || typeof cur !== "object") return null;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur ?? null;
}

/** SOQL datetime literal (no quotes). */
export function soqlDateTime(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Quote a SOQL string literal. */
export function soqlString(v: string): string {
  return `'${v.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}
