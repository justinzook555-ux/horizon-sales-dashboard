import type { Metadata } from "next";
import Link from "next/link";
import { Circle } from "@/components/scoreboard/circle";
import { PageHeader } from "@/components/shell/page-header";
import { frameQuery } from "@/components/shell/toolbar";
import { requireViewer } from "@/lib/auth/session";
import { MEASURES } from "@/lib/config/metrics";
import { SCORE_METRIC_DEFS } from "@/lib/config/scorecard";
import { GREEN_CIRCLE_RULE } from "@/lib/scoreboard";
import { getTeamScorecard } from "@/lib/services/scorecard";
import type { SearchParams } from "@/lib/services/filters";

export const maxDuration = 300;
export const metadata: Metadata = { title: "How scoring works" };

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-surface px-6 py-5">
      <h2 className="text-[16px] font-semibold text-ink">{title}</h2>
      <div className="mt-2 space-y-2 text-[14px] leading-relaxed text-ink-2">{children}</div>
    </section>
  );
}

/** The explanations kept off the scoreboard: how points, the goal and each target work. */
export default async function ScoringPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const viewer = await requireViewer();
  const d = await getTeamScorecard(viewer, await searchParams);
  const { board, frame } = d;
  const t = board.team;
  const q = frameQuery(frame, {}, false);

  return (
    <>
      <PageHeader title="How scoring works" description={<Link href={`/${q}`} className="underline underline-offset-2">Back to the Team Dashboard</Link>} />
      <div className="grid max-w-4xl gap-4">
        <Block title="One circle, one point">
          <p className="font-semibold text-ink">{GREEN_CIRCLE_RULE} The number under each circle is the figure it was judged on.</p>
          <ul className="space-y-1.5">
            <li className="flex items-center gap-2">
              <Circle color="green" size="sm" /> Target met: 1 point.
            </li>
            <li className="flex items-center gap-2">
              <Circle color="red" size="sm" /> Target missed: 0 points.
            </li>
            <li className="flex items-center gap-2">
              <Circle color="gray" size="sm" /> Not counted: left out of both the points earned and the points possible, so it never counts as a miss.
            </li>
          </ul>
        </Block>

        <Block title="The team score">
          <p>
            Each salesperson can earn one point per target: {t.formula.toLowerCase()}. The team score is the points earned divided by the points counted (gray circles left out).
          </p>
          <p>
            Right now: {t.earned} of {t.eligible} counted points earned = {t.percentText}.{t.excluded > 0 && ` ${t.exclusion}.`}
          </p>
          <p>
            The team goal is {t.goal}% of the counted points: {t.required} of {t.eligible} points (always rounded up, so the goal is never shown as met when it isn&apos;t). {t.achieved ? "The goal is met." : `${t.remaining} more ${t.remaining === 1 ? "point is" : "points are"} needed.`}
          </p>
          <p>The big number is green at 80% and above, yellow from 70% to 79%, and red below 70%.</p>
        </Block>

        <Block title="Weekly averages">
          <p>
            Calls and talk time are judged per working week. When the period isn&apos;t exactly one full week, the number is an average: the total divided by the working days so far (today included), times five. The heading then says &quot;avg.&quot; Hover a circle to see the total behind the average and what today&apos;s pace needs.
          </p>
        </Block>

        <Block title="The targets">
          <ul className="divide-y divide-line">
            {board.columns.map((c) => (
              <li key={c.key} className="py-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <Link href={c.href} className="font-semibold text-ink hover:underline">
                    {c.label}
                  </Link>
                  <span className="text-[13px] font-semibold text-ink-2">Target {c.target}</span>
                </div>
                <p className="mt-0.5 text-[13px] text-ink-3">{MEASURES[SCORE_METRIC_DEFS[c.key].measure].description}</p>
              </li>
            ))}
          </ul>
          {d.judged.length > 0 && (
            <p className="text-[13px] text-ink-3">
              Quote categories only judge quotes whose window has closed, so a result can be fairly judged:{" "}
              {d.judged.map((j, i) => (
                <span key={j.key}>
                  {i > 0 && "; "}
                  {SCORE_METRIC_DEFS[j.key].label} — {j.label.replace(/^Quotes sent/, "quotes sent")}
                </span>
              ))}
              .
            </p>
          )}
          {d.other.length > 0 && <p className="text-[13px] text-ink-3">Not part of the score: {d.other.map((o) => o.label).join(", ")}. Their figures are under Other metrics.</p>}
        </Block>

        <Block title="Why a circle can be gray">
          <ul className="list-disc space-y-1 pl-5">
            <li>Too few records in the period to judge fairly (for example, only a couple of new leads).</li>
            <li>No records at all in the period.</li>
            <li>No approved target for that salesperson.</li>
            <li>The category&apos;s data hasn&apos;t been verified by management yet.</li>
          </ul>
          <p>Hover a gray circle to see which one applies.</p>
        </Block>
      </div>
    </>
  );
}
