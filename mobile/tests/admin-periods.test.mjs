import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addDays,
  isIsoDate,
  isPeriod,
  monthGrid,
  monthOf,
  periodDates,
  shopDate,
} from "../src/lib/admin-periods.ts";

test("the shop's day is Almaty's, not the device's", () => {
  // 20:30 UTC on 10 December is already 11 December in Almaty (UTC+5).
  assert.equal(shopDate(new Date("2026-12-10T20:30:00Z")), "2026-12-11");
  assert.equal(shopDate(new Date("2026-12-10T10:00:00Z")), "2026-12-10");
});

test("quick periods count back from today, inclusive", () => {
  const today = "2026-03-01";
  assert.deepEqual(periodDates("today", today), { date_from: today, date_to: today });
  assert.deepEqual(periodDates("yesterday", today), {
    date_from: "2026-02-28",
    date_to: "2026-02-28",
  });
  assert.deepEqual(periodDates("7", today), { date_from: "2026-02-23", date_to: today });
  assert.deepEqual(periodDates("30", today), { date_from: "2026-01-31", date_to: today });
  assert.equal(addDays("2024-02-28", 1), "2024-02-29");
  assert.equal(isPeriod("7"), true);
  assert.equal(isPeriod("90"), false);
});

test("a date must be real", () => {
  assert.equal(isIsoDate("2026-02-28"), true);
  assert.equal(isIsoDate("2026-02-30"), false);
  assert.equal(isIsoDate("28.02.2026"), false);
});

test("the month grid starts on Monday and pads with nulls", () => {
  // 1 December 2026 is a Tuesday.
  const weeks = monthGrid("2026-12");
  assert.deepEqual(weeks[0], [
    null,
    "2026-12-01",
    "2026-12-02",
    "2026-12-03",
    "2026-12-04",
    "2026-12-05",
    "2026-12-06",
  ]);
  assert.equal(weeks.flat().filter(Boolean).length, 31);
  assert.ok(weeks.every((w) => w.length === 7));
  assert.equal(weeks.at(-1)?.at(-1), null);
  // February 2027 starts on a Monday and has 28 days: exactly four weeks.
  assert.equal(monthGrid("2027-02").length, 4);
  assert.equal(monthOf("2026-12-11", 1), "2027-01");
  assert.equal(monthOf("2026-01-31", -1), "2025-12");
});
