import type { DocxBlock, DocxDocument, DocxImage } from "./docx";

/**
 * Спека weekly-digest: еженедельный DOCX-дайджест дельт проекта.
 * Без LLM — структурированные факты: diff аудита, позиции, нейро-метрики,
 * открытые действия. Первый дайджест — baseline (снапшота для сравнения нет).
 */

/** Цикл SEO/GEO-работ — схема в шапке дайджеста (спека docx-mermaid). */
export const WEEKLY_DIGEST_LOOP_MERMAID = `graph LR
  A[Семантика] --> B[Контент]
  B --> C[Гейты качества]
  C --> D[Публикация]
  D --> E[Мониторинг]
  E --> F[Этот дайджест]
  F --> A`;

export interface WeeklyDigestAuditDelta {
  /** null — baseline (нет предыдущего снапшота). */
  newFindings: number;
  resolvedFindings: number;
  worsenedFindings: number;
  improvedFindings: number;
  /** Критичные новые находки (severity=critical) — топ для действий. */
  criticalNew: readonly string[];
}

export interface WeeklyDigestPositionMover {
  phrase: string;
  /** Позиция неделю назад → сейчас (null — не было данных). */
  before: number | null;
  after: number | null;
}

export interface WeeklyDigestNeuroEngine {
  engine: string;
  mentionRateDelta: number | null;
  citationRateDelta: number | null;
  /** Средний sentiment score за неделю (neuro-sentiment), null — нет данных. */
  sentimentAvg: number | null;
  checks: number;
}

export interface WeeklyDigestInput {
  projectName: string;
  domain: string;
  generatedAt: string;
  /** Например «05.12.2026 – 12.12.2026» или «за 7 дней». */
  periodLabel: string;
  audit: WeeklyDigestAuditDelta | null;
  /** Топ-5 рост + топ-5 падение позиций за неделю. */
  positionGainers: readonly WeeklyDigestPositionMover[];
  positionLosers: readonly WeeklyDigestPositionMover[];
  neuroEngines: readonly WeeklyDigestNeuroEngine[];
  /** Топ открытых TO DO + критичные новые находки. */
  actions: readonly string[];
  /** «Советник»: приоритеты недели, собранные правилами из тех же фактов. */
  advisor: readonly string[];
  openTodoCount: number;
  /** PNG схемы цикла работ (renderMermaidPng), если рендер удался. */
  loopDiagram?: DocxImage;
}

export interface WeeklyDigestAdvisorInput {
  /** Ключи в зоне 11–30 позиций (быстрые победы). */
  quickWinsTotal: number;
  /** Ближайший к ТОП-10 ключ — для конкретики примера. */
  quickWinExample?: { phrase: string; position: number } | null;
  criticalNewCount: number;
  topLoser?: { phrase: string; before: number | null; after: number | null } | null;
  /** Движки ИИ-поиска с отрицательной дельтой цитирования за неделю. */
  citationDropEngines: readonly string[];
}

/**
 * Детерминированный «советник» дайджеста (спека weekly-digest-advisor):
 * до 5 строк приоритетов из фактов отчёта, без LLM и без новых данных.
 */
export function buildWeeklyDigestAdvisor(input: WeeklyDigestAdvisorInput): string[] {
  const lines: string[] = [];
  if (input.criticalNewCount > 0) {
    lines.push(`Разобрать ${input.criticalNewCount} критичных новых находок аудита.`);
  }
  if (input.quickWinsTotal > 0) {
    const example = input.quickWinExample;
    const tail = example ? `, ближайший: «${example.phrase}» — #${example.position}` : "";
    lines.push(`Дожать до ТОП-10: ${input.quickWinsTotal} ключей на позициях 11–30${tail}.`);
  }
  if (input.topLoser && input.topLoser.before !== null && input.topLoser.after !== null) {
    lines.push(
      `Просадка «${input.topLoser.phrase}»: #${input.topLoser.before} → #${input.topLoser.after} — проверить SERP и каннибализацию.`,
    );
  }
  if (input.citationDropEngines.length > 0) {
    lines.push(
      `Падение цитирования в ИИ-поиске (${input.citationDropEngines.join(", ")}) — обновить и дополнить контент.`,
    );
  }
  return lines.slice(0, 5);
}

const pctDelta = (value: number | null): string => {
  if (value === null) return "н/д";
  const sign = value > 0 ? "+" : "";
  return `${sign}${Math.round(value * 100)} п.п.`;
};

const pos = (value: number | null): string => (value === null ? "—" : String(value));

export function buildWeeklyDigestDocument(input: WeeklyDigestInput): DocxDocument {
  const blocks: DocxBlock[] = [
    { type: "heading", level: 1, text: `Еженедельный дайджест: ${input.projectName}` },
    {
      type: "paragraph",
      text: `Домен: ${input.domain} · Сформирован: ${input.generatedAt.slice(0, 10)} · Период: ${input.periodLabel}`,
    },
    ...(input.loopDiagram
      ? [{ type: "image" as const, ...input.loopDiagram, alt: "Цикл SEO/GEO-работ" }]
      : []),
  ];

  // 1. Аудит
  blocks.push({ type: "heading", level: 2, text: "Аудит сайта" });
  if (input.audit === null) {
    blocks.push({
      type: "paragraph",
      text: "Первый дайджест: базовый снапшот аудита. Сравнение появится со следующей недели.",
    });
  } else {
    blocks.push({
      type: "table",
      header: ["Показатель", "За неделю"],
      rows: [
        ["Новые находки", String(input.audit.newFindings)],
        ["Решённые находки", String(input.audit.resolvedFindings)],
        ["Ухудшились", String(input.audit.worsenedFindings)],
        ["Улучшились", String(input.audit.improvedFindings)],
      ],
    });
    if (input.audit.criticalNew.length > 0) {
      blocks.push({ type: "paragraph", runs: [{ text: "Критичные новые:", bold: true }] });
      for (const item of input.audit.criticalNew.slice(0, 10)) {
        blocks.push({ type: "bullet", text: item });
      }
    }
  }

  // 2. Позиции
  blocks.push({ type: "heading", level: 2, text: "Позиции в поиске" });
  const positionRows = [
    ...input.positionGainers.map((m) => ["▲", m.phrase, pos(m.before), pos(m.after)] as const),
    ...input.positionLosers.map((m) => ["▼", m.phrase, pos(m.before), pos(m.after)] as const),
  ];
  if (positionRows.length === 0) {
    blocks.push({ type: "paragraph", text: "Данных по позициям за неделю нет." });
  } else {
    blocks.push({
      type: "table",
      header: ["", "Запрос", "Было", "Стало"],
      rows: positionRows.map((row) => [...row]),
    });
  }

  // 3. Нейро-видимость
  if (input.neuroEngines.length > 0) {
    blocks.push({ type: "heading", level: 2, text: "Нейро-видимость (AI-поиск)" });
    blocks.push({
      type: "table",
      header: ["Движок", "Проверок", "Δ упоминания", "Δ цитирования", "Тональность"],
      rows: input.neuroEngines.map((engine) => [
        engine.engine,
        String(engine.checks),
        pctDelta(engine.mentionRateDelta),
        pctDelta(engine.citationRateDelta),
        engine.sentimentAvg === null ? "н/д" : engine.sentimentAvg.toFixed(2),
      ]),
    });
  }

  // 4. Действия
  blocks.push({ type: "heading", level: 2, text: "Что сделать" });
  if (input.actions.length === 0) {
    blocks.push({
      type: "paragraph",
      text: `Открытых задач: ${input.openTodoCount}. Критичных действий не выявлено.`,
    });
  } else {
    blocks.push({
      type: "paragraph",
      text: `Открытых задач в TO DO: ${input.openTodoCount}. Приоритеты недели:`,
    });
    for (const action of input.actions.slice(0, 5)) {
      blocks.push({ type: "bullet", text: action });
    }
  }

  // 5. Советник: приоритеты недели
  blocks.push({ type: "heading", level: 2, text: "Приоритеты недели" });
  if (input.advisor.length === 0) {
    blocks.push({ type: "paragraph", text: "Данных для рекомендаций недостаточно." });
  } else {
    for (const line of input.advisor.slice(0, 5)) {
      blocks.push({ type: "bullet", text: line });
    }
  }

  return { blocks };
}
