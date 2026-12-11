"use client";

import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { NA, hours, minutes, money, moneyCompact, num, num1, pct } from "@/lib/format";

/**
 * Chart conventions (applied everywhere):
 * - one y-axis per chart, never two;
 * - 2px lines, rounded bar tops, recessive grid and axes;
 * - a target is a dashed reference line labelled "Target";
 * - missing data is a gap (null), never drawn as zero;
 * - hover shows exact values; 2+ series always get a legend.
 */

export type ChartUnit = "percent" | "currency" | "count" | "minutes" | "hours" | "per_week";

const C = {
  s1: "#257de0",
  s2: "#f47230",
  s3: "#00b894",
  grid: "#e7e7e7",
  axis: "#c2c2c2",
  tick: "#7c8596",
  ink: "#152033",
  target: "#152033",
};

export function formatUnit(v: number | null | undefined, unit: ChartUnit, compact = false): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return NA;
  switch (unit) {
    case "percent":
      return pct(v, compact ? 0 : 1);
    case "currency":
      return compact ? moneyCompact(v) : money(v);
    case "count":
      return num(v);
    case "minutes":
      return compact ? `${num(v)}m` : minutes(v);
    case "hours":
      return hours(v);
    case "per_week":
      return num1(v);
  }
}

interface Point {
  label: string;
  value: number | null;
}

function TipBox({ title, rows }: { title: string; rows: { name: string; value: string; color?: string; dashed?: boolean }[] }) {
  return (
    <div className="rounded-md border border-line bg-surface px-2.5 py-1.5 text-[12px] shadow-md">
      <div className="mb-0.5 font-medium text-ink">{title}</div>
      {rows.map((r) => (
        <div key={r.name} className="flex items-center gap-2 text-ink-2">
          {r.color && (
            <span
              className="inline-block h-0.5 w-3"
              style={{ background: r.dashed ? undefined : r.color, borderTop: r.dashed ? `2px dashed ${r.color}` : undefined }}
            />
          )}
          <span>{r.name}</span>
          <span className="ml-auto pl-3 font-medium text-ink tabular">{r.value}</span>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------

/** Tiny trend line for KPI cards. Gaps where a period has no data. */
export function Sparkline({ data, unit, target, ariaLabel }: { data: Point[]; unit: ChartUnit; target?: number | null; ariaLabel: string }) {
  const hasData = data.some((d) => d.value !== null);
  if (!hasData) {
    return <div className="flex h-10 items-center text-[11px] text-ink-3">No trend data for these periods</div>;
  }
  return (
    <div className="h-10 w-full" role="img" aria-label={ariaLabel}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 4, right: 4, bottom: 2, left: 4 }}>
          <YAxis hide domain={["auto", "auto"]} />
          <XAxis dataKey="label" hide />
          {target !== null && target !== undefined && <ReferenceLine y={target} stroke={C.target} strokeOpacity={0.35} strokeDasharray="3 3" strokeWidth={1} />}
          <Tooltip
            cursor={{ stroke: C.axis, strokeWidth: 1 }}
            content={({ active, payload, label }) =>
              active && payload?.length ? <TipBox title={String(label)} rows={[{ name: "Value", value: formatUnit(payload[0].value as number | null, unit) }]} /> : null
            }
          />
          <Line type="monotone" dataKey="value" stroke={C.s1} strokeWidth={2} dot={false} activeDot={{ r: 3, strokeWidth: 0 }} connectNulls={false} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

// ---------------------------------------------------------------------------

/** Line chart over time with an optional dashed target line. */
export function TrendChart({
  data,
  unit,
  target,
  height = 220,
  name = "Actual",
  ariaLabel,
}: {
  data: Point[];
  unit: ChartUnit;
  target?: number | null;
  height?: number;
  name?: string;
  ariaLabel: string;
}) {
  if (!data.some((d) => d.value !== null)) return <EmptyChart height={height} />;
  return (
    <div style={{ height }} role="img" aria-label={ariaLabel}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 12, right: 52, bottom: 0, left: 0 }}>
          <CartesianGrid stroke={C.grid} vertical={false} />
          <XAxis dataKey="label" tick={{ fontSize: 11, fill: C.tick }} tickLine={false} axisLine={{ stroke: C.axis }} interval="preserveStartEnd" />
          <YAxis
            tick={{ fontSize: 11, fill: C.tick }}
            tickLine={false}
            axisLine={false}
            width={56}
            tickFormatter={(v: number) => formatUnit(v, unit, true)}
            domain={unit === "percent" ? [0, (max: number) => Math.min(100, Math.ceil((Math.max(max, target ?? 0) + 5) / 10) * 10)] : [0, "auto"]}
          />
          {target !== null && target !== undefined && (
            <ReferenceLine
              y={target}
              stroke={C.target}
              strokeDasharray="5 4"
              strokeWidth={1.5}
              label={{ value: "Target", position: "right", fontSize: 11, fill: C.ink }}
            />
          )}
          <Tooltip
            cursor={{ stroke: C.axis, strokeWidth: 1 }}
            content={({ active, payload, label }) =>
              active && payload?.length ? (
                <TipBox
                  title={String(label)}
                  rows={[
                    { name, value: formatUnit(payload[0].value as number | null, unit), color: C.s1 },
                    ...(target !== null && target !== undefined ? [{ name: "Target", value: formatUnit(target, unit), color: C.target, dashed: true }] : []),
                  ]}
                />
              ) : null
            }
          />
          <Line
            type="monotone"
            dataKey="value"
            name={name}
            stroke={C.s1}
            strokeWidth={2}
            dot={{ r: 3, strokeWidth: 0, fill: C.s1 }}
            activeDot={{ r: 5, stroke: "#fff", strokeWidth: 2 }}
            connectNulls={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

// ---------------------------------------------------------------------------

/** Bars over time (e.g. monthly sales) with an optional dashed target line. */
export function BarTrendChart({
  data,
  unit,
  target,
  height = 220,
  name = "Actual",
  ariaLabel,
}: {
  data: Point[];
  unit: ChartUnit;
  target?: number | null;
  height?: number;
  name?: string;
  ariaLabel: string;
}) {
  if (!data.some((d) => d.value !== null)) return <EmptyChart height={height} />;
  return (
    <div style={{ height }} role="img" aria-label={ariaLabel}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 12, right: 52, bottom: 0, left: 0 }} barCategoryGap="22%">
          <CartesianGrid stroke={C.grid} vertical={false} />
          <XAxis dataKey="label" tick={{ fontSize: 11, fill: C.tick }} tickLine={false} axisLine={{ stroke: C.axis }} interval="preserveStartEnd" />
          <YAxis tick={{ fontSize: 11, fill: C.tick }} tickLine={false} axisLine={false} width={56} tickFormatter={(v: number) => formatUnit(v, unit, true)} />
          {target !== null && target !== undefined && (
            <ReferenceLine
              y={target}
              stroke={C.target}
              strokeDasharray="5 4"
              strokeWidth={1.5}
              ifOverflow="extendDomain"
              label={{ value: "Target", position: "right", fontSize: 11, fill: C.ink }}
            />
          )}
          <Tooltip
            cursor={{ fill: "#f0f2f5" }}
            content={({ active, payload, label }) =>
              active && payload?.length ? (
                <TipBox
                  title={String(label)}
                  rows={[
                    { name, value: formatUnit(payload[0].value as number | null, unit), color: C.s1 },
                    ...(target !== null && target !== undefined ? [{ name: "Target", value: formatUnit(target, unit), color: C.target, dashed: true }] : []),
                  ]}
                />
              ) : null
            }
          />
          <Bar dataKey="value" name={name} fill={C.s1} radius={[4, 4, 0, 0]} maxBarSize={36} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

// ---------------------------------------------------------------------------

/** Two series side by side (e.g. outbound vs inbound calls per day). */
export function PairedBarChart({
  data,
  series,
  unit,
  height = 220,
  ariaLabel,
}: {
  data: Record<string, string | number | null>[];
  series: [{ key: string; name: string }, { key: string; name: string }];
  unit: ChartUnit;
  height?: number;
  ariaLabel: string;
}) {
  if (!data.length) return <EmptyChart height={height} />;
  const colors = [C.s1, C.s2];
  return (
    <div style={{ height }} role="img" aria-label={ariaLabel}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barGap={2} barCategoryGap="20%">
          <CartesianGrid stroke={C.grid} vertical={false} />
          <XAxis dataKey="label" tick={{ fontSize: 11, fill: C.tick }} tickLine={false} axisLine={{ stroke: C.axis }} interval="preserveStartEnd" minTickGap={12} />
          <YAxis tick={{ fontSize: 11, fill: C.tick }} tickLine={false} axisLine={false} width={40} allowDecimals={false} tickFormatter={(v: number) => formatUnit(v, unit, true)} />
          <Legend itemSorter={null} verticalAlign="top" align="right" height={24} iconType="square" iconSize={10} wrapperStyle={{ fontSize: 12, color: C.tick }} />
          <Tooltip
            cursor={{ fill: "#f0f2f5" }}
            content={({ active, payload, label }) =>
              active && payload?.length ? (
                <TipBox
                  title={String(label)}
                  rows={payload.map((p, i) => ({ name: String(p.name), value: formatUnit(p.value as number | null, unit), color: colors[i] }))}
                />
              ) : null
            }
          />
          {series.map((s, i) => (
            <Bar key={s.key} dataKey={s.key} name={s.name} fill={colors[i]} radius={[3, 3, 0, 0]} maxBarSize={18} isAnimationActive={false} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function EmptyChart({ height = 220, message = "No data for this period" }: { height?: number; message?: string }) {
  return (
    <div style={{ height }} className="flex items-center justify-center rounded-md border border-dashed border-line text-[13px] text-ink-3">
      {message}
    </div>
  );
}
