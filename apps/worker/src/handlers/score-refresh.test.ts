import { describe, expect, it } from "vitest";
import { refreshSeoScore } from "./score-refresh";
import { createMemoryStore, seedPage } from "./test-support";

/** F-T2-14: шаг `scores` пересчитывает SEO-скор из сохранённых находок. */

describe("refreshSeoScore", () => {
  it("пересчитывает скор по формуле §17.17 и перезаписывает score", async () => {
    const { store, state } = createMemoryStore();
    seedPage(state, { url: "https://site.test/" });
    seedPage(state, { url: "https://site.test/about" });
    state.findings = [
      {
        id: "f1",
        ruleId: "h1_missing",
        severity: "critical",
        url: "https://site.test/",
        evidenceRefs: [],
        data: { message: "Нет H1" },
      },
    ];

    const report = await refreshSeoScore(store, "run-1");

    expect(report.crawlablePages).toBe(2);
    expect(report.findings).toBe(1);
    // coverage = 0.5 → min(1, 0.5/0.1) = 1 → штраф 30.
    expect(report.value).toBe(70);
    expect(state.scores).toHaveLength(1);
    expect(state.scores[0]).toMatchObject({ kind: "seo", scope: "site", value: 70 });
  });

  it("без страниц краула честно отказывает", async () => {
    const { store } = createMemoryStore();
    await expect(refreshSeoScore(store, "run-1")).rejects.toMatchObject({ code: "validation" });
  });

  it("пустые находки дают 100", async () => {
    const { store, state } = createMemoryStore();
    seedPage(state, { url: "https://site.test/" });
    const report = await refreshSeoScore(store, "run-1");
    expect(report.value).toBe(100);
    expect(report.rules).toBe(0);
  });
});
