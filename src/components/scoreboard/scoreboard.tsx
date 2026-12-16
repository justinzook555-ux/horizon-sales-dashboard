"use client";

import { ArrowDown, ArrowUp } from "lucide-react";
import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import type { Board, BoardCell, BoardColumn, BoardRow } from "@/lib/metrics/board";
import type { ScoreMetricKey } from "@/lib/config/scorecard";
import { cn } from "@/lib/utils";
import { Circle, CircleLegend, SCORE_INK } from "./circle";

type SortKey = "score" | "name" | ScoreMetricKey;

const CIRCLE_RANK = { green: 0, red: 1, gray: 2 } as const;

function sortRows(rows: BoardRow[], key: SortKey, desc: boolean): BoardRow[] {
  if (key === "score") return desc ? rows : [...rows].reverse();
  const out = [...rows].sort((a, b) => {
    if (key === "name") return a.name.localeCompare(b.name);
    const x = a.cells[key];
    const y = b.cells[key];
    const cx = x ? CIRCLE_RANK[x.color] : 3;
    const cy = y ? CIRCLE_RANK[y.color] : 3;
    if (cx !== cy) return cx - cy;
    const vx = x?.value ?? -Infinity;
    const vy = y?.value ?? -Infinity;
    return vy - vx || a.name.localeCompare(b.name);
  });
  // Name sorts A→Z first; categories best first.
  return key === "name" ? (desc ? out.reverse() : out) : desc ? out : out.reverse();
}

/** Actual / Target / Remaining / Points earned, then the one thing to do. */
export function CircleDetails({ cell, showLink }: { cell: BoardCell; showLink?: boolean }) {
  const a = cell.advice;
  const head = { met: "border-good bg-good-wash", missed: "border-bad bg-bad-wash", excluded: "border-line bg-none-wash" }[a.state];
  return (
    <div className="text-left">
      <div className={cn("-mx-3 -mt-3 mb-2.5 flex items-center gap-2 rounded-t-md border-b px-3 py-2", head)}>
        <Circle color={cell.color} size="sm" />
        <span className="text-[12px] font-bold tracking-wide text-ink">{cell.title}</span>
      </div>
      {a.lines.length > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px]">
          {a.lines.map((l) => (
            <div key={l.label} className="contents">
              <dt className="text-ink-3">{l.label}</dt>
              <dd className="text-right font-semibold text-ink tabular-nums">
                {l.value}
                {l.sub && <div className="text-[11px] font-normal text-ink-3">{l.sub}</div>}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {a.action && <p className="mt-2.5 text-[13px] leading-snug font-bold text-ink">{a.action}</p>}
      {a.more && <p className="mt-1.5 text-[12px] leading-snug text-ink-2">{a.more}</p>}
      {a.final && <p className="mt-2.5 text-[12px] leading-snug font-medium text-ink-2">{a.final}</p>}
      {a.note && <p className="mt-1.5 text-[12px] leading-snug text-ink-3">{a.note}</p>}
      {showLink && (
        <Link href={cell.href} className="mt-2.5 inline-block text-[12px] font-semibold text-navy underline underline-offset-2">
          Open the records
        </Link>
      )}
    </div>
  );
}

/** A circle with its number underneath: hover or focus shows the details, click opens the records. */
export function CircleCell({ cell, size = "md" }: { cell: BoardCell; size?: "md" | "lg" }) {
  const [open, setOpen] = useState(false);
  // Touch screens: the first tap shows the details (with a link), it doesn't open the records.
  const [touched, setTouched] = useState(false);
  const touch = useRef(false);
  const openAtPress = useRef(false);
  const anchor = useRef<HTMLAnchorElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const show = () => {
    window.clearTimeout(timer.current);
    setOpen(true);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(false), 120);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <Link
          ref={anchor}
          href={cell.href}
          aria-label={cell.label}
          className="group inline-flex flex-col items-center gap-1 rounded-lg px-2 py-1 outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-navy/40"
          onPointerDown={(e) => {
            touch.current = e.pointerType !== "mouse";
            // Whether the details were already showing before this tap (a tap also focuses the link).
            openAtPress.current = open;
            if (touch.current) setTouched(true);
          }}
          onKeyDown={() => {
            touch.current = false;
          }}
          onClick={(e) => {
            if (touch.current && !openAtPress.current) {
              e.preventDefault();
              setOpen(true);
            }
          }}
          onPointerEnter={(e) => e.pointerType === "mouse" && show()}
          onPointerLeave={(e) => e.pointerType === "mouse" && hide()}
          onFocus={show}
          onBlur={hide}
        >
          <Circle color={cell.color} size={size} />
          <span className="text-[15px] leading-none font-semibold whitespace-nowrap text-ink tabular-nums">
            {cell.number}
            {cell.target && <span className="text-[12px] font-medium text-ink-3"> / {cell.target}</span>}
          </span>
        </Link>
      </PopoverAnchor>
      <PopoverContent
        side="bottom"
        align="center"
        className="w-72 p-3"
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onInteractOutside={(e) => {
          if (anchor.current?.contains(e.target as Node)) e.preventDefault();
        }}
        onPointerEnter={(e) => e.pointerType === "mouse" && show()}
        onPointerLeave={(e) => e.pointerType === "mouse" && hide()}
      >
        <CircleDetails cell={cell} showLink={touched} />
      </PopoverContent>
    </Popover>
  );
}

function Points({ row, size = "md" }: { row: BoardRow; size?: "md" | "tv" }) {
  if (row.percent === null)
    return (
      <span className="text-[20px] font-semibold text-ink-3" aria-label="No points can be counted yet">
        —
      </span>
    );
  return (
    <span className="inline-flex flex-col items-center leading-none" aria-label={`${row.points} of ${row.eligible} points, ${Math.round(row.percent)}%`}>
      <span className={cn("font-bold text-ink tabular-nums", size === "tv" ? "text-[28px]" : "text-[20px]")}>
        <span className={size === "tv" ? "text-[36px]" : "text-[26px]"}>{row.points}</span>
        <span className="text-ink-3">/{row.eligible}</span>
      </span>
      <span className={cn("mt-1 font-semibold tabular-nums", SCORE_INK[row.color], size === "tv" ? "text-[16px]" : "text-[12px]")}>{Math.round(row.percent)}%</span>
    </span>
  );
}

function SortButton({ label, active, desc, onClick, className }: { label: string; active: boolean; desc: boolean; onClick: () => void; className?: string }) {
  const Icon = desc ? ArrowDown : ArrowUp;
  return (
    <button type="button" onClick={onClick} className={cn("inline-flex items-center gap-1 rounded px-1 py-0.5 font-semibold tracking-wide uppercase hover:text-ink", active ? "text-ink" : "text-ink-3", className)}>
      {label}
      {active && <Icon className="size-3" aria-hidden />}
    </button>
  );
}

function ColumnHead({ col, tv, onSort, active, desc }: { col: BoardColumn; tv: boolean; onSort?: () => void; active?: boolean; desc?: boolean }) {
  const label = tv ? (
    <span className="block text-[20px] leading-tight font-bold text-ink">{col.label}</span>
  ) : (
    <Link href={col.href} className="block text-[13px] leading-tight font-bold text-ink hover:underline hover:underline-offset-4">
      {col.label}
    </Link>
  );
  return (
    <div className="flex flex-col items-center gap-1">
      {label}
      <span className={cn("leading-tight font-semibold tracking-wide whitespace-nowrap text-ink-3 uppercase", tv ? "text-[15px]" : "text-[10.5px]")}>
        Target <span className="text-ink-2 normal-case">{col.target}</span>
      </span>
      {onSort && (
        <button type="button" onClick={onSort} className={cn("no-print mt-0.5 inline-flex items-center gap-0.5 rounded px-1 text-[10px] font-medium", active ? "text-ink" : "text-ink-3/70 hover:text-ink-2")} aria-label={`Sort by ${col.label}`}>
          Sort{active && (desc ? <ArrowDown className="size-3" aria-hidden /> : <ArrowUp className="size-3" aria-hidden />)}
        </button>
      )}
    </div>
  );
}

/**
 * The unified scoreboard: one row per salesperson, one circle per target,
 * the number it was judged on underneath, and the team totals at the
 * bottom. Every green circle earns one point.
 */
export function Scoreboard({ board, linkReps, tv = false }: { board: Board; linkReps: boolean; tv?: boolean }) {
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "score", desc: true });
  const rows = useMemo(() => sortRows(board.rows, sort.key, sort.desc), [board.rows, sort]);
  const toggle = (key: SortKey) => setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: key !== "name" }));
  const { columns, team } = board;

  if (!columns.length)
    return (
      <div className="rounded-2xl border border-line bg-surface px-6 py-10 text-center text-[14px] text-ink-2">
        No targets are counting toward the score yet. Once management verifies a category and approves its targets, its circles appear here.
      </div>
    );

  return (
    <div className={cn("rounded-2xl border border-line bg-surface", !tv && "overflow-x-auto xl:overflow-visible")}>
      <table className="w-full border-separate border-spacing-0">
        <caption className="sr-only">Scoreboard: one circle per target; every green circle earns one point.</caption>
        <thead>
          <tr>
            <th scope="col" className={cn("sticky left-0 z-20 rounded-tl-2xl border-b border-line bg-surface text-left align-bottom", tv ? "px-6 py-2 text-[16px]" : "top-0 px-5 py-3 text-[11px]")}>
              {tv ? <span className="font-semibold tracking-wide text-ink-3 uppercase">Salesperson</span> : <SortButton label="Salesperson" active={sort.key === "name"} desc={sort.desc} onClick={() => toggle("name")} />}
            </th>
            <th scope="col" className={cn("z-10 border-b border-line bg-surface text-center align-bottom", tv ? "px-4 py-2 text-[16px]" : "sticky top-0 px-3 py-3 text-[11px]")}>
              {tv ? <span className="font-semibold tracking-wide text-ink-3 uppercase">Points</span> : <SortButton label="Points" active={sort.key === "score"} desc={sort.desc} onClick={() => toggle("score")} />}
            </th>
            {columns.map((c, i) => (
              <th
                key={c.key}
                scope="col"
                className={cn("z-10 border-b border-line bg-surface text-center align-bottom", tv ? "px-3 py-2" : "sticky top-0 min-w-[112px] px-2 py-3", i === columns.length - 1 && "rounded-tr-2xl")}
              >
                <ColumnHead col={c} tv={tv} onSort={tv ? undefined : () => toggle(c.key)} active={sort.key === c.key} desc={sort.desc} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.repId} className={cn(r.perfect && "bg-good-wash/60")}>
              <th scope="row" className={cn("sticky left-0 z-[5] border-b border-line text-left font-semibold whitespace-nowrap text-ink", r.perfect ? "bg-[#f3faf4]" : "bg-surface", tv ? "px-6 py-0.5 text-[28px]" : "px-5 py-2.5 text-[16px]")}>
                {linkReps && !tv ? (
                  <Link href={r.href} className="hover:underline hover:underline-offset-4" title={r.fullName}>
                    {r.name}
                  </Link>
                ) : (
                  <span title={r.fullName}>{r.name}</span>
                )}
                {r.perfect && <span className={cn("ml-2 align-middle font-semibold tracking-wide text-good-ink uppercase", tv ? "text-[14px]" : "text-[10px]")}>Perfect</span>}
              </th>
              <td className={cn("border-b border-line text-center", tv ? "px-4 py-0.5" : "px-3 py-2")}>
                <Points row={r} size={tv ? "tv" : "md"} />
              </td>
              {columns.map((c) => {
                const cell = r.cells[c.key];
                return (
                  <td key={c.key} className={cn("border-b border-line text-center", tv ? "px-2 py-0.5" : "px-1 py-1.5")}>
                    {cell ? tv ? <TvCell cell={cell} /> : <CircleCell cell={cell} /> : null}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="bg-[#f2f4f8]">
            <th scope="row" className={cn("sticky left-0 z-[5] rounded-bl-2xl bg-[#f2f4f8] text-left font-extrabold tracking-[0.12em] text-ink uppercase", tv ? "px-6 py-2 text-[26px]" : "px-5 py-3.5 text-[15px]")}>
              Team
            </th>
            <td className={cn("text-center", tv ? "px-4 py-2" : "px-3 py-3")}>
              {team.eligible ? (
                <span className="inline-flex flex-col items-center leading-none" aria-label={`Team: ${team.earned} of ${team.eligible} points, ${team.percentText}`}>
                  <span className={cn("font-extrabold text-ink tabular-nums", tv ? "text-[34px]" : "text-[22px]")}>
                    {team.earned}
                    <span className="text-ink-3">/{team.eligible}</span>
                  </span>
                  <span className={cn("mt-1 font-bold tabular-nums", SCORE_INK[team.color], tv ? "text-[18px]" : "text-[12px]")}>{team.percentText}</span>
                </span>
              ) : (
                <span className="text-[20px] font-semibold text-ink-3">—</span>
              )}
            </td>
            {columns.map((c, i) => (
              <td key={c.key} className={cn("text-center", tv ? "px-2 py-2" : "px-2 py-3", i === columns.length - 1 && "rounded-br-2xl")}>
                {c.scored ? (
                  <span className={cn("font-extrabold tabular-nums", SCORE_INK[c.color], tv ? "text-[30px]" : "text-[19px]")} aria-label={`${c.label}: ${c.met} of ${c.scored} points`}>
                    {c.met}
                    <span className="font-bold text-ink-3">/{c.scored}</span>
                  </span>
                ) : (
                  <span className="text-[18px] font-semibold text-ink-3">—</span>
                )}
              </td>
            ))}
          </tr>
        </tfoot>
      </table>
      {!tv && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3">
          <CircleLegend />
          <span className="hidden text-[12px] text-ink-3 md:inline">Hover a circle for the details · click it for the records</span>
          <span className="text-[12px] text-ink-3 md:hidden">Swipe sideways for every target · tap a circle for the details</span>
        </div>
      )}
    </div>
  );
}

/** TV: no pop-ups or links, bigger circles and numbers. */
function TvCell({ cell }: { cell: BoardCell }) {
  return (
    <span className="inline-flex flex-col items-center gap-0.5" aria-label={cell.label}>
      <Circle color={cell.color} size="tv" />
      <span className="text-[21px] leading-tight font-semibold whitespace-nowrap text-ink tabular-nums">
        {cell.number}
        {cell.target && <span className="text-[16px] font-medium text-ink-3"> / {cell.target}</span>}
      </span>
    </span>
  );
}
