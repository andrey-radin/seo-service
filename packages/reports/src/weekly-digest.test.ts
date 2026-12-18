import { describe, expect, it } from "vitest";
import { buildDocumentXml } from "./docx";
import {
  buildWeeklyDigestAdvisor,
  buildWeeklyDigestDocument,
  type WeeklyDigestInput,
} from "./weekly-digest";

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
    advisor: ["Дожать до ТОП-10: 4 ключей на позициях 11–30."],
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

  it("советник: секция «Приоритеты недели» с рекомендациями", () => {
    const xml = buildDocumentXml(buildWeeklyDigestDocument(fixture()));
    expect(xml).toContain("Приоритеты недели");
    expect(xml).toContain("Дожать до ТОП-10");
  });

  it("советник пуст — честная заглушка", () => {
    const xml = buildDocumentXml(buildWeeklyDigestDocument(fixture({ advisor: [] })));
    expect(xml).toContain("Данных для рекомендаций недостаточно");
  });

  it("loopDiagram → image-блок в начале документа (спека docx-mermaid)", () => {
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    const xml = buildDocumentXml(
      buildWeeklyDigestDocument(
        fixture({ loopDiagram: { png, widthPx: 200, heightPx: 60 } }),
      ),
    );
    expect(xml).toContain("<w:drawing>");
    expect(xml).toContain('r:embed="rId2"');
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

describe("buildWeeklyDigestAdvisor (спека weekly-digest-advisor)", () => {
  const empty = {
    quickWinsTotal: 0,
    criticalNewCount: 0,
    citationDropEngines: [] as string[],
  };

  it("пустые данные → пустой список", () => {
    expect(buildWeeklyDigestAdvisor(empty)).toEqual([]);
  });

  it("критичные находки — первая рекомендация", () => {
    const lines = buildWeeklyDigestAdvisor({ ...empty, criticalNewCount: 3 });
    expect(lines[0]).toContain("3 критичных новых находок");
  });

  it("quick wins с примером ближайшего ключа", () => {
    const lines = buildWeeklyDigestAdvisor({
      ...empty,
      quickWinsTotal: 4,
      quickWinExample: { phrase: "котёл для дома", position: 12 },
    });
    expect(lines[0]).toContain("4 ключ");
    expect(lines[0]).toContain("«котёл для дома»");
    expect(lines[0]).toContain("#12");
  });

  it("просадка позиций и падение цитирования", () => {
    const lines = buildWeeklyDigestAdvisor({
      ...empty,
      topLoser: { phrase: "аудит сайта", before: 5, after: 9 },
      citationDropEngines: ["yandex", "gpt"],
    });
    expect(lines.join("\n")).toContain("«аудит сайта»");
    expect(lines.join("\n")).toContain("yandex, gpt");
  });

  it("не больше 5 строк", () => {
    const lines = buildWeeklyDigestAdvisor({
      quickWinsTotal: 9,
      quickWinExample: { phrase: "x", position: 15 },
      criticalNewCount: 2,
      topLoser: { phrase: "y", before: 3, after: 8 },
      citationDropEngines: ["z"],
    });
    expect(lines.length).toBeLessThanOrEqual(5);
  });
});
