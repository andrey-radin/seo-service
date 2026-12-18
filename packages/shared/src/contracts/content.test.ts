import { describe, expect, it } from "vitest";
import * as contentContract from "./content";

describe("content approval contract", () => {
  it("exports the exact six required blocking gate IDs", () => {
    expect(contentContract).toHaveProperty("REQUIRED_BLOCKING_GATE_IDS", [
      "ownership",
      "url_uniqueness",
      "body_hygiene",
      "facts_evidence",
      "sources_links",
      "duplicates",
    ]);
  });
});
