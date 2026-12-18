import { describe, expect, it } from "vitest";
import { actionItemShares, circleNumber, doneText, type ActionItemCounts } from "@/lib/scoreboard";

/**
 * Action items: each salesperson's period list split by where each item is
 * now, as shown under the circle and in its details box: % done; % left
 * (still to do in the Action Center); and, when there are any, % pending
 * review (completed, waiting for a manager or the data: not in the Action
 * Center to do, not done yet) and % taken off (removed as too old). The
 * figures add up to 100%; a share with any items never reads 0%, one short of
 * the whole list never reads 100%; an empty list shows nothing.
 */

const c = (done: number, left: number, pending = 0, takenOff = 0): ActionItemCounts => ({ done, left, pending, takenOff });
const pct = (k: number, n: number) => (k / n) * 100; // as computeActionItems works it out

describe("the split of the period's list: worked examples", () => {
  it("done and left only: whole percentages adding up to 100", () => {
    expect(actionItemShares(c(6, 6), 80)).toEqual({ done: "50%", left: "50%", pending: null, takenOff: null });
    expect(actionItemShares(c(9, 11), 80)).toEqual({ done: "45%", left: "55%", pending: null, takenOff: null });
    // 1 of 8 is 12.5%: shown as 13% done, so 87% left (not 88%), keeping the total at 100%.
    expect(actionItemShares(c(1, 7), 80)).toEqual({ done: "13%", left: "87%", pending: null, takenOff: null });
  });

  it("items pending review or taken off are not 'left': each has its own share", () => {
    // 6 done, 5 still to do, 1 completed and pending review (of 12).
    expect(actionItemShares(c(6, 5, 1), 80)).toEqual({ done: "50%", left: "42%", pending: "8%", takenOff: null });
    // 5 done, 4 to do, 1 pending review, 1 taken off as too old (of 11). 5 of 11 is 45.45%, which the
    // circle shows as 46% (as it always has); the other 54% splits exactly: 46 + 36 + 9 + 9 = 100.
    expect(actionItemShares(c(5, 4, 1, 1), 80)).toEqual({ done: "46%", left: "36%", pending: "9%", takenOff: "9%" });
    // Nothing done or left to do: all waiting for review.
    expect(actionItemShares(c(0, 0, 3), 80)).toEqual({ done: "0%", left: "0%", pending: "100%", takenOff: null });
    expect(actionItemShares(c(0, 5, 0, 5), 80)).toEqual({ done: "0%", left: "50%", pending: null, takenOff: "50%" });
    expect(actionItemShares(c(4, 0, 0, 1), 80)).toEqual({ done: "80%", left: "0%", pending: null, takenOff: "20%" });
  });

  it("all done is the only list at 100% done and 0% left", () => {
    expect(actionItemShares(c(12, 0), 80)).toEqual({ done: "100%", left: "0%", pending: null, takenOff: null });
    expect(actionItemShares(c(0, 12), 80)).toEqual({ done: "0%", left: "100%", pending: null, takenOff: null });
  });

  it("very small shares get a decimal, then a bound, and never read 0% or 100%", () => {
    expect(actionItemShares(c(199, 1), 80)).toMatchObject({ done: "99.5%", left: "0.5%" });
    expect(actionItemShares(c(999, 1), 80)).toMatchObject({ done: "99.9%", left: "0.1%" });
    expect(actionItemShares(c(9999, 1), 80)).toMatchObject({ done: ">99.9%", left: "<0.1%" });
    expect(actionItemShares(c(9998, 1, 1), 80)).toEqual({ done: ">99.9%", left: "<0.1%", pending: "<0.1%", takenOff: null });
    expect(actionItemShares(c(1, 999), 80)).toMatchObject({ done: "0.1%", left: "99.9%" });
    expect(actionItemShares(c(1, 9999), 80)).toMatchObject({ done: "<0.1%", left: ">99.9%" });
    // Half done, one item of 10,000 taken off: it shows as under 0.1%, not 0%.
    expect(actionItemShares(c(5000, 4999, 0, 1), 80)).toEqual({ done: "50%", left: "50%", pending: null, takenOff: "<0.1%" });
    // 1 of 100 pending: whole percent is enough.
    expect(actionItemShares(c(50, 49, 1), 80)).toEqual({ done: "50%", left: "49%", pending: "1%", takenOff: null });
    // 1 of 1,000 pending, the rest split: tenths for the split.
    expect(actionItemShares(c(500, 499, 1), 80)).toEqual({ done: "50%", left: "49.9%", pending: "0.1%", takenOff: null });
  });

  it("the details box always shows one decimal", () => {
    expect(actionItemShares(c(1, 2), null, "detail")).toEqual({ done: "33.3%", left: "66.7%", pending: null, takenOff: null });
    // 45.5 shown for 45.45, so the other three share 54.5: 36.3 + 9.1 + 9.1 (36.36, 9.09, 9.09), adding up to 100.
    expect(actionItemShares(c(5, 4, 1, 1), null, "detail")).toEqual({ done: "45.5%", left: "36.3%", pending: "9.1%", takenOff: "9.1%" });
  });

  it("an empty list shows nothing", () => {
    expect(actionItemShares(c(0, 0), 80)).toBeNull();
    expect(circleNumber("action_items", null, 80)).toBe("—");
  });

  it("% done is the number under the circle; other categories round as before", () => {
    expect(circleNumber("action_items", pct(9999, 10000), 80)).toBe(">99.9%");
    expect(doneText(pct(6, 12), 80)).toBe("50%");
    expect(circleNumber("action_items", 79.24, 80)).toBe("79.2%");
    expect(circleNumber("first_contact", pct(9999, 10000), 60)).toBe("100%");
  });
});

describe("the split of the period's list: every mix", () => {
  const num = (s: string) => Number(s.replace("%", ""));
  const zero = /^0(\.0)?%$/;
  const whole = /^100(\.0)?%$/;
  const lists: [number, number, number, number][] = [];
  // Every mix of done / left / pending review / taken off for lists of 1 to 40 items.
  for (let n = 1; n <= 40; n++)
    for (let d = 0; d <= n; d++)
      for (let l = 0; l <= n - d; l++)
        for (let p = 0; p <= n - d - l; p++) lists.push([d, l, p, n - d - l - p]);
  // Big lists: the ends, with one or two items of each kind.
  for (const n of [1000, 2500, 10000, 100000])
    for (const p of [0, 1, 2])
      for (const t of [0, 1, 2]) {
        for (const d of [0, 1, 2, Math.floor(n / 2), n - p - t - 2, n - p - t - 1, n - p - t]) if (d >= 0 && n - d - p - t >= 0) lists.push([d, n - d - p - t, p, t]);
        for (const l of [0, 1, 2]) for (const d of [0, 1, 2]) if (n - d - l - t >= 0) lists.push([d, l, n - d - l - t, t]);
      }

  it("adds up to 100%, never shows 0% for a share with items or 100% for less than the whole list, and stays close to the truth", () => {
    const problems: string[] = [];
    let checked = 0;
    for (const [d, l, p, t] of lists) {
      const n = d + l + p + t;
      for (const target of [80, 100, null])
        for (const precision of ["circle", "detail"] as const) {
          checked++;
          const s = actionItemShares(c(d, l, p, t), target, precision);
          const say = (why: string) => problems.length < 20 && problems.push(`${why}: ${d}/${l}/${p}/${t} target ${target} ${precision} → ${JSON.stringify(s)}`);
          if (!s) {
            say("no figure");
            continue;
          }
          if (s.done !== (precision === "circle" ? circleNumber("action_items", pct(d, n), target) : doneText(pct(d, n), target, "detail"))) say("% done differs from the circle");
          if ((s.pending === null) !== (p === 0) || (s.takenOff === null) !== (t === 0)) say("a share shown or hidden wrongly");
          const shares: [string, number][] = [
            [s.done, d],
            [s.left, l],
            [s.pending ?? "0%", p],
            [s.takenOff ?? "0%", t],
          ];
          let bounded = false;
          let sum = 0;
          for (const [text, k] of shares) {
            if (k === 0 && !zero.test(text)) say("an empty share isn't 0%");
            if (k > 0 && zero.test(text)) say("a share with items reads 0%");
            if (k < n && whole.test(text)) say("less than the whole list reads 100%");
            if (k === n && text !== "100%") say("the whole list isn't 100%");
            const exact = pct(k, n);
            if (text.startsWith("<")) {
              bounded = true;
              if (text !== "<0.1%" || !(exact < 0.2)) say("lower bound");
            } else if (text.startsWith(">")) {
              bounded = true;
              if (text !== ">99.9%" || !(exact > 99.8)) say("upper bound");
            } else {
              sum += num(text);
              const allowed = precision === "detail" ? 0.15 : 1.55;
              if (Math.abs(num(text) - exact) > allowed + 1e-9) say("too far from the true share");
            }
          }
          if (!bounded && Math.abs(sum - 100) > 1e-9) say("doesn't add up to 100%");
        }
    }
    expect(problems).toEqual([]);
    expect(checked).toBeGreaterThan(800_000);
  });
});
