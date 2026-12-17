import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { passcodeSettings } from "@/lib/auth/passcode";
import { WARM_HEADER, isWarmKey } from "@/lib/auth/warm-key";
import { warmPageServer } from "@/lib/services/warm";

// The page server's wake-up call, sent by the sync's server after each sync
// (lib/auth/warm-key.ts). A page, not an API route, so that Vercel runs it on
// the same server as the dashboard's pages. Without the key it is "not found".
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export default async function Warm() {
  const h = await headers();
  if (!(await isWarmKey(h.get(WARM_HEADER), passcodeSettings()))) notFound();
  return <p>{await warmPageServer()}</p>;
}
