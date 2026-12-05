import { describe, expect, it } from "vitest";
import { buildDocumentXml } from "./docx";
import { buildWeeklyDigestDocument, type WeeklyDigestInput } from "./weekly-digest";

/** Спека weekly-digest: модель дайджеста и docx-разметка. */

function fixture(overrides: Partial<WeeklyDigestInput> = {}): WeeklyDigestInput {
  return {
    projectName: "wolfrus.ru",
    domain: "wolfrus.ru",
    generatedAt: "2026-12-12T09:00:00.000Z",
    periodLabel: "2026-12-05 – 2026-12-12",
    audit: {
      newFindings: 3,
      resolvedFindings: 5,
      worsenedFindings: 1,
      improvedFindings: 2,
      criticalNew: ["critical: missing title на /old"],
    },
    positionGainers: [{ phrase: "seo аудит", before: 15, after: 8 }],
    positionLosers: [{ phrase: "аудит сайта", before: 5, after: 9 }],
    neuroEngines: [
      {
        engine: "yandex",
        mentionRateDelta: 0.1,
        citationRateDelta: -0.05,
        sentimentAvg: 0.4,
        checks: 35,
      },
    ],
    actions: ["Добавить title на 3 страницах", "Проверить canonical"],
    openTodoCount: 7,
    ...overrides,
  };
}

describe("buildWeeklyDigestDocument (спека weekly-digest)", () => {
  it("baseline: audit=null → честная пометка первого дайджеста", () => {
    const xml = buildDocumentXml(buildWeeklyDigestDocument(fixture({ audit: null })));
    expect(xml).toContain("Первый дайджест");
    expect(xml).toContain("Еженедельный дайджест: wolfrus.ru");
  });

  it("comparison: дельты аудита, позиции, нейро, действия", () => {
    const xml = buildDocumentXml(buildWeeklyDigestDocument(fixture()));
    expect(xml).toContain("Новые находки");
    expect(xml).toContain("Решённые находки");
    expect(xml).toContain("critical: missing title");
    expect(xml).toContain("seo аудит");
    expect(xml).toContain("+10 п.п."); // mentionRateDelta 0.1
    expect(xml).toContain("-5 п.п."); // citationRateDelta -0.05
    expect(xml).toContain("Добавить title");
    expect(xml).toContain("Открытых задач в TO DO: 7");
  });

  it("пустые данные — валидный документ с заглушками", () => {
    const xml = buildDocumentXml(
      buildWeeklyDigestDocument(
        fixture({
          audit: null,
          positionGainers: [],
          positionLosers: [],
          neuroEngines: [],
          actions: [],
        }),
      ),
    );
    expect(xml).toContain("Данных по позициям за неделю нет");
    expect(xml).toContain("Критичных действий не выявлено");
  });
});
