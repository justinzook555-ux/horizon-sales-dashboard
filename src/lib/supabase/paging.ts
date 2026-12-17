// Helpers for reading large tables quickly. No database client in here, so
// they can be tested on their own.

type Page<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

/**
 * Fetch every row of a query in Id order, 1,000 at a time, each page
 * starting after the last Id seen. Unlike page numbers (offsets), every page
 * costs the same however deep it is, so 100,000+ rows stay quick.
 * `build(afterId)` must filter on id > afterId when afterId is set, order by
 * id ascending and limit to `pageSize`.
 */
export async function fetchAllAfterId<T extends { id?: unknown }>(
  build: (afterId: string | null, pageSize: number) => Page<T>,
  pageSize = 1000,
): Promise<T[]> {
  const out: T[] = [];
  let after: string | null = null;
  for (;;) {
    const { data, error } = await build(after, pageSize);
    if (error) throw new Error(error.message);
    if (!data?.length) break;
    out.push(...data);
    if (data.length < pageSize) break;
    after = String(data[data.length - 1].id);
  }
  return out;
}

/**
 * Where the next page of a date-ordered read starts (see fetchAllByTime):
 * on or after a date, after a date, or, for a run of rows that share one
 * date, at that date after an Id.
 */
export type TimeStep = { gte: string } | { gt: string } | { eq: string; afterId: string | null };

/**
 * Fetch every row of a date window in date order, 1,000 at a time.
 *
 * Each page asks only for rows on or after the last page's latest date, a
 * plain filter the database can estimate and answer by walking its date
 * index for about one page of rows. (Pages in Id order alone could make it
 * look through the whole window, or the whole table, for every page, which
 * made reads hit the database's time limit at Horizon.) Rows sharing the
 * page's latest date are read again with the next page, and kept once. If a
 * whole page shares one date, that date's rows are read by Id, then the
 * read carries on after it.
 *
 * `build(step)` must apply the step to the date column (and, for `eq` with
 * an `afterId`, id > afterId), order by the date column then id, and limit
 * to `pageSize`. Dates are passed back exactly as the database sent them.
 */
export async function fetchAllByTime<T extends Record<string, unknown>>(
  timeColumn: string,
  build: (step: TimeStep | null, pageSize: number) => Page<T>,
  pageSize = 1000,
): Promise<T[]> {
  const out: T[] = [];
  const at = (r: T) => {
    const v = r[timeColumn];
    if (v === null || v === undefined) throw new Error(`A row without ${timeColumn} can't be paged by date.`);
    return String(v);
  };
  const page = async (step: TimeStep | null) => {
    const { data, error } = await build(step, pageSize);
    if (error) throw new Error(error.message);
    return data ?? [];
  };
  let step: TimeStep | null = null;
  for (;;) {
    const rows = await page(step);
    if (rows.length < pageSize) {
      out.push(...rows);
      return out;
    }
    const last = at(rows[rows.length - 1]);
    if (at(rows[0]) !== last) {
      // Keep everything before the latest date; its rows come with the next page.
      for (const r of rows) if (at(r) !== last) out.push(r);
      step = { gte: last };
      continue;
    }
    // A whole page on one date: read that date's rows by Id, then go on after it.
    out.push(...rows);
    let afterId = String(rows[rows.length - 1].id);
    for (;;) {
      const more = await page({ eq: last, afterId });
      out.push(...more);
      if (more.length < pageSize) break;
      afterId = String(more[more.length - 1].id);
    }
    step = { gt: last };
  }
}

export interface TimeSlice {
  /** Inclusive start (ISO instant). */
  from: string;
  /** Exclusive end (ISO instant); null for the last, open-ended slice. */
  to: string | null;
}

/**
 * Split the time from `fromIso` onward into back-to-back windows of
 * `months` calendar months, so each window can be read at the same time as
 * the others. The last window has no end, so nothing dated later (or in the
 * future) is missed. Every instant falls in exactly one window.
 */
export function timeSlices(fromIso: string, months: number, now: Date = new Date()): TimeSlice[] {
  const out: TimeSlice[] = [];
  let from = new Date(fromIso);
  for (let i = 0; i < 1000; i++) {
    const to = new Date(from);
    to.setUTCMonth(to.getUTCMonth() + months);
    if (to.getTime() > now.getTime()) break;
    out.push({ from: from.toISOString(), to: to.toISOString() });
    from = to;
  }
  out.push({ from: from.toISOString(), to: null });
  return out;
}

/** Run at most `limit` of the given jobs at once. */
export function createLimiter(limit: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  const next = () => {
    if (active >= limit) return;
    const start = queue.shift();
    if (start) start();
  };
  return function run<R>(job: () => Promise<R>): Promise<R> {
    return new Promise<R>((resolve, reject) => {
      queue.push(() => {
        active++;
        job()
          .then(resolve, reject)
          .finally(() => {
            active--;
            next();
          });
      });
      next();
    });
  };
}
