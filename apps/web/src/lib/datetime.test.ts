import { describe, expect, it } from "vitest";
import { formatMskDate, formatMskDateTime } from "./datetime";

/** Отображение дат в интерфейсе — фиксированный МСК, независимо от UTC в БД. */

describe("формат дат в МСК", () => {
  it("показывает время запуска в МСК, а не в UTC", () => {
    expect(formatMskDateTime(new Date("2026-12-06T21:30:00.000Z"))).toBe("07.12.2026, 00:30");
  });

  it("граница суток считается по МСК", () => {
    expect(formatMskDate(new Date("2026-12-06T21:00:00.000Z"))).toBe("07.12.2026");
    expect(formatMskDate(new Date("2026-12-06T20:59:00.000Z"))).toBe("06.12.2026");
  });

  it("принимает ISO-строку", () => {
    expect(formatMskDateTime("2026-12-06T09:05:00.000Z")).toBe("06.12.2026, 12:05");
  });
});
