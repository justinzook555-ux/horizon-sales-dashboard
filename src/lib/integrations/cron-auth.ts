import "server-only";
import { timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";

/**
 * Scheduled jobs are called by Vercel Cron, which sends
 * "Authorization: Bearer <CRON_SECRET>". Anything else is refused.
 */
export function isCronRequest(req: Request): boolean {
  const secret = env.cronSecret();
  if (!secret) return false;
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}
