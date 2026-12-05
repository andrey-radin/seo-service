import { describe, expect, it } from "vitest";
import { repeatsNeeded, wilsonInterval } from "./stats";

/**
 * Методология видимости в ИИ-ответах (habr 1102722): доля попаданий на серии
 * повторов + интервал Уилсона; число повторов — по NIST (z=1.96, доля 0.5).
 */
describe("wilsonInterval", () => {
  it("k=6,n=20 → ~[0.145, 0.52] (пример из статьи)", () => {
    const ci = wilsonInterval(6, 20);
    expect(ci).not.toBeNull();
    expect(ci!.low).toBeGreaterThan(0.14);
    expect(ci!.low).toBeLessThan(0.15);
    expect(ci!.high).toBeGreaterThan(0.51);
    expect(ci!.high).toBeLessThan(0.53);
  });

  it("k=30,n=100 → ~[0.22, 0.40]", () => {
    const ci = wilsonInterval(30, 100);
    expect(ci!.low).toBeGreaterThan(0.21);
    expect(ci!.low).toBeLessThan(0.23);
    expect(ci!.high).toBeGreaterThan(0.39);
    expect(ci!.high).toBeLessThan(0.41);
  });

  it("n=0 → null; k=0 и k=n дают границы внутри [0,1]", () => {
    expect(wilsonInterval(0, 0)).toBeNull();
    expect(wilsonInterval(5, 0)).toBeNull();
    const zero = wilsonInterval(0, 10)!;
    expect(zero.low).toBe(0);
    expect(zero.high).toBeGreaterThan(0);
    expect(zero.high).toBeLessThan(0.4);
    const all = wilsonInterval(10, 10)!;
    expect(all.high).toBe(1);
    expect(all.low).toBeGreaterThan(0.6);
  });

  it("результат детерминирован и ограничен [0,1]", () => {
    for (const [k, n] of [
      [1, 3],
      [7, 13],
      [0, 1],
      [1, 1],
    ] as const) {
      const ci = wilsonInterval(k, n)!;
      expect(ci.low).toBeGreaterThanOrEqual(0);
      expect(ci.high).toBeLessThanOrEqual(1);
      expect(ci.low).toBeLessThanOrEqual(ci.high);
    }
  });
});

describe("repeatsNeeded", () => {
  it("таблица из статьи: ±20→25, ±15→43, ±10→97, ±5→385", () => {
    expect(repeatsNeeded(0.2)).toBe(25);
    expect(repeatsNeeded(0.15)).toBe(43);
    expect(repeatsNeeded(0.1)).toBe(97);
    expect(repeatsNeeded(0.05)).toBe(385);
  });

  it("margin вне (0,1) → бросает", () => {
    expect(() => repeatsNeeded(0)).toThrow();
    expect(() => repeatsNeeded(1)).toThrow();
    expect(() => repeatsNeeded(-0.1)).toThrow();
  });
});
