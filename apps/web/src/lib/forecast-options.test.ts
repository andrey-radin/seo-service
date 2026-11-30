import { describe, expect, it } from "vitest";
import { buildForecastOptions } from "./forecast-options";

describe("buildForecastOptions", () => {
  it("uses measured demand and latest position without inventing missing values", () => {
    const options = buildForecastOptions({
      semantics: [{ phrase: "SEO", shows: 1000, commerciality: 80, competition: 40 }],
      positions: [
        { phrase: "SEO", date: "2026-10-01", organicPosition: 20 },
        { phrase: "SEO", date: "2026-11-01", organicPosition: 11 },
      ],
    });
    expect(options).toEqual([{
      phrase: "SEO", queryFrequency: 1000, currentPosition: 11,
      businessValue: 80, competitorStrength: 40,
    }]);
  });
});
