import { LlmError, type LlmProvider, type StructuredInput } from "@seo/llm";
import { describe, expect, it } from "vitest";
import { createLlmInterpretHandler, type LlmInterpretReport } from "./llm-interpret";
import { createMemoryStore, createTestContext, seedPage } from "./test-support";

/** F-T2-14: шаг `llm` — нарратив только по агрегатам и деградация в fact-only. */

const NARRATIVE = {
  summary: "На сайте нет H1 на главной.",
  priorities: ["Починить H1"],
  risks: ["Просадка релевантности"],
};

function fakeProvider(
  value: typeof NARRATIVE,
  onInput?: (input: StructuredInput<unknown>) => void,
): LlmProvider {
  return {
    name: "test",
    listModels: async () => [],
    complete: async () => ({
      text: value.summary,
      model: "test-model",
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      costUsd: 0,
      finishReason: "stop",
    }),
    completeStructured: async <T>(input: StructuredInput<T>) => {
      onInput?.(input as StructuredInput<unknown>);
      return {
        value: input.schema.parse(value),
        completion: {
          text: JSON.stringify(value),
          model: "test-model",
          usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
          costUsd: 0.001,
          finishReason: "stop",
        },
        retries: 0,
      };
    },
  };
}

function reportOf(manifests: Map<string, Record<string, unknown>>, runId: string): LlmInterpretReport {
  return manifests.get(runId)?.llm as LlmInterpretReport;
}

function seeded() {
  const { store, state } = createMemoryStore();
  seedPage(state, {
    url: "https://site.test/",
    meta: { title: "Главная", wordCount: 120 },
  });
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
  state.scores = [
    {
      kind: "seo",
      scope: "site",
      url: null,
      value: 70,
      breakdown: { crawlablePages: 1, entries: [] },
      scoringVersion: "1.0.0",
    },
  ];
  return { store, state };
}

describe("createLlmInterpretHandler", () => {
  it("без провайдера честно пишет unavailable", async () => {
    const { store, state } = seeded();
    const { ctx, job } = createTestContext({ kind: "llm_interpret", payload: {} });

    const result = await createLlmInterpretHandler(store).handle(ctx);

    expect(result?.completeness).toBe(1);
    const report = reportOf(state.manifests, job.runId);
    expect(report.status).toBe("unavailable");
    expect(report.narrative).toBeNull();
    expect(report.reason).toContain("LLM_API_KEY");
  });

  it("с провайдером сохраняет нарратив и usage, не отправляя сырой текст страниц", async () => {
    const { store, state } = seeded();
    let seen: StructuredInput<unknown> | null = null;
    const provider = fakeProvider(NARRATIVE, (input) => {
      seen = input;
    });

    const { ctx, job } = createTestContext({ kind: "llm_interpret", payload: {} });
    await createLlmInterpretHandler(store, { providerFactory: () => provider }).handle(ctx);

    const report = reportOf(state.manifests, job.runId);
    expect(report.status).toBe("done");
    expect(report.model).toBe("test-model");
    expect(report.narrative?.summary).toBe(NARRATIVE.summary);
    expect(report.usage?.totalTokens).toBe(15);
    expect(report.costUsd).toBe(0.001);

    expect(seen).not.toBeNull();
    const userMessage = seen!.messages.find((message) => message.role === "user")!;
    expect(userMessage.content).toContain("h1_missing");
    expect(userMessage.content).toContain("\"seoScore\":70");
  });

  it("сжимает техпроверки и TO DO до сводки, не отправляя постраничные строки", async () => {
    const { store } = seeded();
    let seen: StructuredInput<unknown> | null = null;
    const rows = Array.from({ length: 200 }, (_, index) => ({
      url: `https://site.test/page-${index}`,
      status: 200,
      issues: ["TLS: транспорт не отдал данные сертификата"],
    }));
    const { ctx } = createTestContext({
      kind: "llm_interpret",
      payload: {},
      manifest: {
        techChecks: {
          rows,
          urlCount: 200,
          checked: 200,
          failed: 0,
          summary: { statusOk: 200, https: 200, missingHeaders: { "x-frame-options": 5 } },
        },
        todo: {
          tasks: Array.from({ length: 30 }, (_, index) => ({
            ruleId: `rule_${index}`,
            severity: "warning",
            priority: 50,
            affected: ["https://site.test/"],
          })),
        },
      },
    });

    await createLlmInterpretHandler(store, {
      providerFactory: () => fakeProvider(NARRATIVE, (input) => {
        seen = input;
      }),
    }).handle(ctx);

    const userMessage = seen!.messages.find((message) => message.role === "user")!;
    expect(userMessage.content).toContain("\"urlCount\":200");
    expect(userMessage.content).toContain("\"x-frame-options\":5");
    expect(userMessage.content).toContain("\"total\":30");
    // Постраничных строк в промпте нет.
    expect(userMessage.content).not.toContain("page-42");
    expect(userMessage.content.length).toBeLessThan(4_000);
  });

  it("ошибка провайдера деградирует в fact-only, а не роняет шаг", async () => {
    const { store, state } = seeded();
    const failing: LlmProvider = {
      name: "test",
      listModels: async () => [],
      complete: async () => {
        throw new LlmError("provider_unavailable", "no route");
      },
      completeStructured: async () => {
        throw new LlmError("provider_unavailable", "no route");
      },
    };

    const { ctx, job } = createTestContext({ kind: "llm_interpret", payload: {} });
    const result = await createLlmInterpretHandler(store, {
      providerFactory: () => failing,
    }).handle(ctx);

    expect(result?.completeness).toBe(1);
    const report = reportOf(state.manifests, job.runId);
    expect(report.status).toBe("unavailable");
    expect(report.reason).toBe("provider_unavailable: no route");
  });

  it("browser lane отвергается", async () => {
    const { store } = seeded();
    const { ctx } = createTestContext({
      kind: "llm_interpret",
      payload: {},
      lane: "browser",
    });
    await expect(createLlmInterpretHandler(store).handle(ctx)).rejects.toMatchObject({
      code: "engine_unavailable",
    });
  });
});
