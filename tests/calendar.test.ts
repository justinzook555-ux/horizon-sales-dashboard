import { describe, expect, it } from "vitest";
import { DEFAULT_BUSINESS_RULES } from "@/lib/config/business-rules";
import {
  businessDayDeadline,
  businessDayKeyFor,
  businessDaysInKeys,
  businessHoursBetween,
  calendarFromRules,
  dateKeyInTz,
  isWithinBusinessHours,
} from "@/lib/time/calendar";
import { et } from "./helpers";

const cal = calendarFromRules(DEFAULT_BUSINESS_RULES); // Mon–Fri 8–17 ET, US holidays

describe("business hours", () => {
  it("counts only time inside business hours on the same day", () => {
    expect(businessHoursBetween(et("2026-12-08", "09:00"), et("2026-12-08", "11:30"), cal)).toBeCloseTo(2.5);
  });

  it("skips nights", () => {
    // Tue 4pm → Wed 9am = 1h Tue + 1h Wed
    expect(businessHoursBetween(et("2026-12-08", "16:00"), et("2026-12-09", "09:00"), cal)).toBeCloseTo(2);
  });

  it("skips weekends", () => {
    // Fri 4pm → Mon 9am = 1h + 1h
    expect(businessHoursBetween(et("2026-12-11", "16:00"), et("2026-12-14", "09:00"), cal)).toBeCloseTo(2);
  });

  it("skips holidays (Thanksgiving and the day after)", () => {
    // Wed 4pm → Mon 9am across Thu/Fri holidays = 1h + 1h
    expect(businessHoursBetween(et("2026-11-25", "16:00"), et("2026-11-30", "09:00"), cal)).toBeCloseTo(2);
  });

  it("is zero when both instants are outside business hours on the same night", () => {
    expect(businessHoursBetween(et("2026-12-08", "18:00"), et("2026-12-08", "22:00"), cal)).toBe(0);
  });

  it("handles the daylight-saving change correctly (no phantom hour)", () => {
    // Fri Mar 6 2026 4pm → Mon Mar 9 9am; DST starts Sun Mar 8.
    expect(businessHoursBetween(et("2026-03-06", "16:00"), et("2026-03-09", "09:00"), cal)).toBeCloseTo(2);
    // Fall back: Fri Oct 30 → Mon Nov 2 (DST ends Sun Nov 1).
    expect(businessHoursBetween(et("2026-10-30", "16:00"), et("2026-11-02", "09:00"), cal)).toBeCloseTo(2);
  });

  it("knows whether a moment is inside office hours", () => {
    expect(isWithinBusinessHours(et("2026-12-08", "08:00"), cal)).toBe(true); // opening time counts
    expect(isWithinBusinessHours(et("2026-12-08", "16:59"), cal)).toBe(true);
    expect(isWithinBusinessHours(et("2026-12-08", "17:00"), cal)).toBe(false); // closing time doesn't
    expect(isWithinBusinessHours(et("2026-12-08", "07:59"), cal)).toBe(false);
    expect(isWithinBusinessHours(et("2026-12-12", "10:00"), cal)).toBe(false); // Saturday
    expect(isWithinBusinessHours(et("2026-12-25", "10:00"), cal)).toBe(false); // holiday
    // 2026-12-08T22:30Z is 5:30pm in New York, after closing, though 10:30am would be "open" in UTC terms.
    expect(isWithinBusinessHours(new Date("2026-12-08T22:30:00Z"), cal)).toBe(false);
  });

  it("uses the configured timezone, not the server's", () => {
    // 2026-12-12T03:30Z is still Dec 11 in New York.
    expect(dateKeyInTz(new Date("2026-12-12T03:30:00Z"), "America/New_York")).toBe("2026-12-11");
  });
});

describe("business-day deadlines", () => {
  it("a lead during business hours is due by close the same day", () => {
    expect(businessDayDeadline(et("2026-12-08", "10:00"), 0, cal)).toEqual(et("2026-12-08", "17:00"));
  });

  it("a lead before opening is due by close that day", () => {
    expect(businessDayDeadline(et("2026-12-08", "06:00"), 0, cal)).toEqual(et("2026-12-08", "17:00"));
  });

  it("a lead after closing belongs to the next business day", () => {
    expect(businessDayKeyFor(et("2026-12-08", "17:30"), cal)).toBe("2026-12-09");
  });

  it("a Friday-evening lead is due Monday close", () => {
    expect(businessDayDeadline(et("2026-12-11", "18:00"), 0, cal)).toEqual(et("2026-12-14", "17:00"));
  });

  it("a weekend lead is due Monday close; next-day deadline is Tuesday", () => {
    expect(businessDayDeadline(et("2026-12-12", "11:00"), 0, cal)).toEqual(et("2026-12-14", "17:00"));
    expect(businessDayDeadline(et("2026-12-12", "11:00"), 1, cal)).toEqual(et("2026-12-15", "17:00"));
  });

  it("two business days after a Wednesday-before-Thanksgiving quote skips the holidays", () => {
    expect(businessDayDeadline(et("2026-11-25", "10:00"), 2, cal)).toEqual(et("2026-12-01", "17:00"));
  });

  it("counts business days in a span", () => {
    expect(businessDaysInKeys("2026-12-01", "2026-12-31", cal)).toBe(22); // 23 weekdays − Christmas
    expect(businessDaysInKeys("2026-11-01", "2026-11-30", cal)).toBe(19); // 21 weekdays − 2 holidays
  });
});
