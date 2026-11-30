import assert from "node:assert/strict";
import test from "node:test";

import {
  formatPacificDateTime,
  getPacificDateTimeParts,
  pacificWallTimeToIso,
  parsePacificInstant,
} from "@/lib/pacific-date-time";

test("parsePacificInstant returns the ISO value or the error message instead of throwing", () => {
  assert.deepEqual(parsePacificInstant("2026-01-15", "12:00"), {
    iso: "2026-01-15T20:00:00.000Z",
  });
  const skipped = parsePacificInstant("2026-03-08", "02:30");
  assert.equal(skipped.iso, undefined);
  assert.match(skipped.error ?? "", /does not exist in Pacific time/);
});

test("converts ordinary operational form values into an ISO payload timestamp", () => {
  const payload = {
    tested_at: pacificWallTimeToIso("2026-01-15", "12:00"),
  };

  assert.deepEqual(payload, {
    tested_at: "2026-01-15T20:00:00.000Z",
  });
});

test("rejects a nonexistent spring-forward wall time", () => {
  assert.throws(
    () => pacificWallTimeToIso("2026-03-08", "02:30"),
    /does not exist in Pacific time/,
  );
});

test("resolves a fall-back overlap to its earlier occurrence", () => {
  assert.equal(
    pacificWallTimeToIso("2026-11-01", "01:30"),
    "2026-11-01T08:30:00.000Z",
  );
});

test("formats operational timestamps and form defaults in Pacific time", () => {
  const instant = new Date("2026-01-15T20:00:00.000Z");

  assert.deepEqual(getPacificDateTimeParts(instant), {
    date: "2026-01-15",
    time: "12:00",
  });
  assert.equal(formatPacificDateTime(instant), "Jan 15, 2026, 12:00 PM");
});

test("keeps date and time formatting stable across Intl implementations", (t) => {
  const NativeDateTimeFormat = Intl.DateTimeFormat;
  class AlternativeDateTimeFormat extends NativeDateTimeFormat {
    override format(value?: number | Date) {
      return this.formatToParts(value).map((part) => part.value).join("");
    }

    override formatToParts(value?: number | Date) {
      const parts = super.formatToParts(value);
      return parts.map((part, index) => {
        if (part.type !== "literal") return part;
        if (parts[index + 1]?.type === "hour") return { ...part, value: "\u00a0at\u202f" };
        if (parts[index + 1]?.type === "dayPeriod") return { ...part, value: "\u202f" };
        return part;
      });
    }
  }
  t.mock.method(
    Intl,
    "DateTimeFormat",
    function alternativeDateTimeFormat(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
      return new AlternativeDateTimeFormat(locales, options);
    },
  );

  const instant = new Date("2026-01-15T20:00:00.000Z");
  assert.equal(formatPacificDateTime(instant), "Jan 15, 2026, 12:00 PM");
  assert.equal(
    formatPacificDateTime(instant, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }),
    "Jan 15, 12:00 PM",
  );
  assert.equal(formatPacificDateTime(instant, { month: "short", day: "numeric", year: "numeric" }), "Jan 15, 2026");
  assert.equal(formatPacificDateTime(instant, { hour: "numeric", minute: "2-digit" }), "12:00 PM");
  assert.equal(
    formatPacificDateTime(instant, { dateStyle: "long", timeStyle: "short" }),
    "January 15, 2026 at 12:00 PM",
  );
  assert.equal(
    formatPacificDateTime(instant, { month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }),
    "January 15 at 12:00 PM",
  );
  assert.equal(
    formatPacificDateTime("2026-01-16T05:00:00.000Z", { hour: "numeric", dayPeriod: "long" }),
    "9 at night",
  );
  assert.equal(formatPacificDateTime("2026-03-08T09:59:00.000Z"), "Mar 8, 2026, 1:59 AM");
  assert.equal(formatPacificDateTime("2026-03-08T10:00:00.000Z"), "Mar 8, 2026, 3:00 AM");
});