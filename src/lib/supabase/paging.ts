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
