import { describe, expect, it } from "vitest";
import { forecastRequestSchema } from "./forecast";

describe("forecastRequestSchema", () => {
  it("accepts explicit planning signals and rejects missing baseline", () => {
    expect(forecastRequestSchema.parse({
      queryFrequency: 1000,
      baselineClicks: 20,
      businessValue: 80,
      currentPosition: 11,
      domainAuthority: 50,
      effort: 5,
      competitorStrength: 40,
    })).toMatchObject({ queryFrequency: 1000, baselineClicks: 20 });
    expect(forecastRequestSchema.safeParse({ queryFrequency: 1000, businessValue: 80 }).success).toBe(false);
  });
});
