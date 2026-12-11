/**
 * The sales team as defined by management (December 2026).
 *
 * Names are used ONLY to help an administrator match each person to their
 * Salesforce User Id during setup. Everywhere else the app identifies reps
 * by Salesforce User Id. The live roster is stored in the database and is
 * managed on Settings → Representatives.
 */
export const PRODUCT_LINES = ["Barns", "Sheds", "Kennels", "Greenhouses", "Coops"] as const;

export interface RosterEntry {
  name: string;
  productLines: string[];
}

export const INITIAL_ROSTER: RosterEntry[] = [
  { name: "David Miller", productLines: ["Barns", "Sheds"] },
  { name: "Denise Chesnet", productLines: ["Barns", "Sheds"] },
  { name: "Nate Zook", productLines: ["Barns", "Sheds"] },
  { name: "Linford Hochstetler", productLines: ["Barns", "Sheds"] },
  { name: "Chris Quattrocchi", productLines: ["Kennels", "Barns"] },
  { name: "Daniela Sanchez", productLines: ["Kennels"] },
  { name: "Joni Nolt", productLines: ["Greenhouses", "Coops"] },
  { name: "Ashley Zook", productLines: ["Greenhouses", "Coops"] },
];

/**
 * People who must never appear in individual reporting, team totals,
 * averages, benchmarks or leaderboards. Reporting is already limited to the
 * roster above (by Salesforce User Id); this list is a second safeguard that
 * stops these people being added to the roster by mistake.
 */
export const PERMANENTLY_EXCLUDED_NAMES = ["Mark Zook", "Nicole Bucala"];

export function isPermanentlyExcludedName(name: string): boolean {
  const n = name.trim().toLowerCase().replace(/\s+/g, " ");
  return PERMANENTLY_EXCLUDED_NAMES.some((x) => x.toLowerCase() === n);
}
