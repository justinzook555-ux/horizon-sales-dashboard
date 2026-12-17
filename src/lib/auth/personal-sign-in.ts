import type { DataRepository } from "@/lib/data/repository";
import { matchRepPasscode } from "./passcode";

/**
 * Personal passcodes are six digits, and the sign-in screen has no name
 * field, so a guess is checked against every salesperson's code at once.
 * To keep guessing slow, the whole team gets this many wrong tries per
 * hour; after that, personal passcodes pause until the hour is up. The team
 * and admin passcodes are checked before this and are never paused.
 */
export const PERSONAL_TRIES_PER_HOUR = 10;

export type PersonalSignIn =
  | { kind: "ok"; repId: string; version: number }
  | { kind: "wrong" }
  | { kind: "paused" }
  | { kind: "unavailable" };

/** Checks a typed personal passcode, counting the try first so tries sent all at once can't slip past the limit. */
export async function checkPersonalPasscode(typed: string, repo: Pick<DataRepository, "signInTry" | "getRepPasscodes" | "getReps">): Promise<PersonalSignIn> {
  let used: number;
  try {
    used = await repo.signInTry(1);
  } catch {
    // Without the counter there is no limit, so personal passcodes stay closed.
    return { kind: "unavailable" };
  }
  if (used > PERSONAL_TRIES_PER_HOUR) return { kind: "paused" };

  const [codes, reps] = await Promise.all([repo.getRepPasscodes(), repo.getReps()]);
  const repId = await matchRepPasscode(typed, codes);
  const rep = reps.find((r) => r.id === repId);
  const code = codes.find((c) => c.repId === repId);
  if (!rep || !code || !rep.active || rep.excluded) return { kind: "wrong" };

  // A right passcode doesn't use up one of the team's tries.
  await repo.signInTry(-1).catch(() => undefined);
  return { kind: "ok", repId: rep.id, version: code.version };
}
