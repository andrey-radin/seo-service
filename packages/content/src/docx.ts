import type { DocxBlock } from "@seo/reports";
import type { ContentReport } from "./report";

/**
 * Сборка `.docx` из отчёта контента. Чистые блоки — файл пишет воркер.
 * Формат повторяет навыки `seo-articles`/`seo-topics`: мета-таблица, структура,
 * FAQ, ключевые фразы; для GEO — темы, промпты и цитируемый материал.
 */

function metaTable(report: ContentReport): DocxBlock {
  const rows: string[][] = [
    ["Бренд", report.brand],
    ["Тема", report.topic],
    ["Регион", report.region],
  ];
  if (report.mode === "article") {
    rows.push(["Тип статьи", report.articleType ?? "—"]);
    rows.push(["Объём", report.wordCount === null ? "—" : `${report.wordCount} слов`]);
  } else {
    rows.push(["Тем", report.count === null ? "—" : String(report.count)]);
    rows.push(["Движки", report.engines?.join(", ") ?? "—"]);
  }
  rows.push(["Модель", report.model ?? "—"]);
  rows.push(["Промпт", report.promptVersion]);
  rows.push(["Кэш", report.cached ? "да" : "нет"]);
  rows.push(["Сгенерировано", report.generatedAt]);
  return { type: "table", header: ["Параметр", "Значение"], rows };
}

function wordstatBlocks(report: ContentReport): DocxBlock[] {
  if (!report.wordstat.requested) return [];
  if (report.wordstat.rows.length === 0) {
    return [
      { type: "heading", level: 2, text: "Частотность Wordstat" },
      {
        type: "paragraph",
        text: report.wordstat.note ?? "Частотность Wordstat недоступна.",
      },
    ];
  }
  return [
    { type: "heading", level: 2, text: "Частотность Wordstat" },
    {
      type: "table",
      header: ["Фраза", "Показы", "Тип"],
      rows: report.wordstat.rows.map((row) => [row.phrase, String(row.shows), row.freqType]),
    },
  ];
}

function notesBlocks(report: ContentReport): DocxBlock[] {
  if (report.notes.length === 0) return [];
  return [
    { type: "heading", level: 2, text: "Пометки" },
    ...report.notes.map((note): DocxBlock => ({ type: "bullet", text: note })),
  ];
}

export function articleDocxBlocks(report: ContentReport): DocxBlock[] {
  const article = report.article;
  const blocks: DocxBlock[] = [{ type: "heading", level: 1, text: article?.title ?? report.topic }];
  blocks.push(metaTable(report));
  if (!article) {
    blocks.push({ type: "paragraph", text: "Статья не сформирована." });
    return blocks;
  }

  blocks.push(
    { type: "heading", level: 2, text: "Метаданные" },
    {
      type: "table",
      header: ["Поле", "Значение"],
      rows: [
        ["Title", article.metaTitle],
        ["Description", article.metaDescription],
        ["Slug", article.slug],
      ],
    },
    { type: "heading", level: 2, text: "Введение" },
    { type: "paragraph", text: article.intro },
  );

  for (const section of article.sections) {
    blocks.push({ type: "heading", level: section.level === 3 ? 3 : 2, text: section.heading });
    for (const paragraph of section.paragraphs) {
      blocks.push({ type: "paragraph", text: paragraph });
    }
    for (const bullet of section.bullets) {
      blocks.push({ type: "bullet", text: bullet });
    }
  }

  if (article.faq.length > 0) {
    blocks.push({ type: "heading", level: 2, text: "FAQ" });
    for (const item of article.faq) {
      blocks.push({ type: "paragraph", runs: [{ text: item.question, bold: true }] });
      blocks.push({ type: "paragraph", text: item.answer });
    }
  }

  if (article.keyPhrases.length > 0) {
    blocks.push(
      { type: "heading", level: 2, text: "Ключевые фразы" },
      ...article.keyPhrases.map((phrase): DocxBlock => ({ type: "bullet", text: phrase })),
    );
  }

  if (article.cta !== null) {
    blocks.push({ type: "heading", level: 2, text: "Призыв к действию" });
    blocks.push({ type: "paragraph", text: article.cta });
  }

  blocks.push(...wordstatBlocks(report), ...notesBlocks(report));
  return blocks;
}

export function geoDocxBlocks(report: ContentReport): DocxBlock[] {
  const geo = report.geo;
  const blocks: DocxBlock[] = [
    { type: "heading", level: 1, text: `GEO-материалы: ${report.topic}` },
    metaTable(report),
  ];
  if (!geo) {
    blocks.push({ type: "paragraph", text: "GEO-материалы не сформированы." });
    return blocks;
  }

  blocks.push(
    { type: "heading", level: 2, text: "Темы" },
    {
      type: "table",
      header: ["№", "Тема", "Интент", "Кластер", "Запросы"],
      rows: geo.topics.map((topic, index) => [
        String(index + 1),
        topic.title,
        topic.intent,
        topic.cluster,
        topic.queries.join("; "),
      ]),
    },
    { type: "heading", level: 2, text: "Промпты для GEO" },
    {
      type: "table",
      header: ["№", "Промпт", "Движок", "Интент"],
      rows: geo.prompts.map((prompt, index) => [
        String(index + 1),
        prompt.prompt,
        prompt.engine,
        prompt.intent,
      ]),
    },
    { type: "heading", level: 2, text: "Материал для цитирования" },
    { type: "heading", level: 3, text: geo.material.title },
    { type: "paragraph", text: geo.material.summary },
    { type: "heading", level: 3, text: "Ключевые факты" },
    {
      type: "table",
      header: ["Утверждение", "Основание"],
      rows: geo.material.keyFacts.map((fact) => [fact.claim, fact.evidence]),
    },
  );

  if (geo.material.qa.length > 0) {
    blocks.push({ type: "heading", level: 3, text: "Вопросы и ответы" });
    for (const item of geo.material.qa) {
      blocks.push({ type: "paragraph", runs: [{ text: item.question, bold: true }] });
      blocks.push({ type: "paragraph", text: item.answer });
    }
  }

  blocks.push(
    { type: "heading", level: 3, text: "Блок цитирования" },
    { type: "paragraph", text: geo.material.citationBlock },
    { type: "heading", level: 3, text: "Фрагмент llms.txt" },
    { type: "paragraph", text: geo.material.llmsTxtSnippet },
    ...wordstatBlocks(report),
    ...notesBlocks(report),
  );
  return blocks;
}

export function contentDocxBlocks(report: ContentReport): DocxBlock[] {
  return report.mode === "geo" ? geoDocxBlocks(report) : articleDocxBlocks(report);
}
