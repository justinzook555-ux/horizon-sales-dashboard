import type { Metadata } from "next";
import { after } from "next/server";
import { redirect } from "next/navigation";
import { Montserrat } from "next/font/google";
import { ensureTvSnapshot, getTvView, tvAccess } from "@/lib/services/tv";
import { TvScoreboard } from "./tv-scoreboard";

export const dynamic = "force-dynamic";
export const maxDuration = 300;
export const metadata: Metadata = { title: "Sales Scorecard" };

// A heavy geometric face, as on a sports scoreboard (bundled with the site at build time).
const scoreboardFont = Montserrat({ subsets: ["latin"], weight: ["600", "700", "800"], display: "swap" });

/**
 * The office TV: one permanent scoreboard (the team score and each
 * salesperson's points), updated at 8, 10, 12, 2 and 4 Eastern. It shows
 * the latest saved update, so reopening it between updates shows the same
 * results (see lib/services/tv.ts). No menus, filters, buttons or customer
 * records. Open with a passcode (Escape leaves TV mode) or with the TV link
 * from Settings (the scoreboard only).
 */
export default async function TvPage() {
  const access = await tvAccess();
  if (!access) redirect("/login?next=%2Ftv");
  let view = await getTvView();
  if (!view.snapshot) {
    // Never shown before: make the first update now so the screen isn't blank.
    await ensureTvSnapshot();
    view = await getTvView();
  } else if (view.due) {
    after(() => ensureTvSnapshot().then(() => undefined));
  }
  return (
    <div className={scoreboardFont.className}>
      <TvScoreboard initial={view} canExit={access === "viewer"} />
    </div>
  );
}
