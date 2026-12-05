import type { DocxBlock, DocxDocument } from "./docx";

/**
 * Спека weekly-digest: еженедельный DOCX-дайджест дельт проекта.
 * Без LLM — структурированные факты: diff аудита, позиции, нейро-метрики,
 * открытые действия. Первый дайджест — baseline (снапшота для сравнения нет).
 */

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
  openTodoCount: number;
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

  return { blocks };
}
