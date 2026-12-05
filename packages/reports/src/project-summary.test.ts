import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { buildDocx } from "./docx";
import { buildProjectSummaryDocument, type ProjectSummaryInput } from "./project-summary";

/** Спека project-docx-report: модель отчёта и валидность DOCX. */

function fixture(overrides: Partial<ProjectSummaryInput> = {}): ProjectSummaryInput {
  return {
    projectName: "wolfrus.ru",
    domain: "wolfrus.ru",
    generatedAt: "2026-12-05T12:00:00.000Z",
    periodLabel: "за 90 дней",
    scores: [
      { kind: "seo", label: "SEO", value: 72 },
      { kind: "geo", label: "GEO", value: 41 },
      { kind: "aeo", label: "AEO", value: null },
    ],
    findings: [
      { severity: "critical", ruleId: "missing_title", title: "Нет title", url: "https://wolfrus.ru/a" },
      { severity: "info", ruleId: "img_alt", title: "Alt у картинок", url: null },
    ],
    neuroEngines: [
      {
        engine: "yandex",
        checks: 40,
        mentionRate: 0.5,
        citationRate: 0.25,
        geoRank: 55,
        sentimentAvg: 0.3,
      },
    ],
    topSourceDomains: [{ domain: "habr.com", citations: 12 }],
    openTodoCount: 3,
    runs: [{ toolId: "manual", status: "Audit snapshot", createdAt: "2026-12-01" }],
    ...overrides,
  };
}

/** Достаёт document.xml из docx-буфера (zip с deflate). */
function documentXml(buffer: Buffer): string {
  // Ищем local header word/document.xml простым сканом имён.
  let offset = 0;
  while (offset < buffer.length - 4) {
    if (buffer.readUInt32LE(offset) !== 0x04034b50) break;
    const nameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const name = buffer.toString("utf8", offset + 30, offset + 30 + nameLen);
    const dataStart = offset + 30 + nameLen + extraLen;
    if (name === "word/document.xml") {
      return inflateRawSync(buffer.subarray(dataStart, dataStart + compressedSize)).toString("utf8");
    }
    offset = dataStart + compressedSize;
  }
  throw new Error("word/document.xml не найден");
}

describe("buildProjectSummaryDocument (спека project-docx-report)", () => {
  it("собирает все секции спецификации", () => {
    const doc = buildProjectSummaryDocument(fixture());
    const xml = documentXml(buildDocx(doc));
    expect(xml).toContain("SEO-отчёт проекта: wolfrus.ru");
    expect(xml).toContain("Сводка скоров");
    expect(xml).toContain("Находки");
    expect(xml).toContain("Нейро-видимость");
    expect(xml).toContain("Топ источников цитирований");
    expect(xml).toContain("Приложение");
    expect(xml).toContain("habr.com");
    expect(xml).toContain("критично");
    expect(xml).toContain("50%"); // mentionRate 0.5
    expect(xml).toContain("н/д"); // aeo value null
  });

  it("пустые данные — честные заглушки, документ валиден", () => {
    const doc = buildProjectSummaryDocument(
      fixture({
        scores: [],
        findings: [],
        neuroEngines: [],
        topSourceDomains: [],
        runs: [],
      }),
    );
    const xml = documentXml(buildDocx(doc));
    expect(xml).toContain("Находок в последнем аудите нет");
    expect(xml).toContain("Открытых задач в TO DO: 3");
  });
});
