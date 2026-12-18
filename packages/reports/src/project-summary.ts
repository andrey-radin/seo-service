import type { DocxBlock, DocxDocument } from "./docx";

/**
 * Спека project-docx-report: модель и DOCX-разметка сводного отчёта проекта.
 * Чистая функция — данные собирает worker-обработчик из репозиториев,
 * здесь только форматирование (русский, таблицы, без скриншотов).
 */

export interface ProjectSummaryScore {
  kind: string;
  label: string;
  /** 0..100 или null — «н/д». */
  value: number | null;
}

export interface ProjectSummaryFinding {
  severity: string;
  ruleId: string;
  title: string;
  url: string | null;
}

export interface ProjectSummaryNeuroEngine {
  engine: string;
  checks: number;
  mentionRate: number | null;
  citationRate: number | null;
  geoRank: number | null;
  /** Средний sentiment score -1..1 (neuro-sentiment), null — не оценивался. */
  sentimentAvg: number | null;
}

export interface ProjectSummarySourceDomain {
  domain: string;
  citations: number;
}

export interface ProjectSummaryRun {
  toolId: string;
  status: string;
  createdAt: string;
}

export interface ProjectSummaryInput {
  projectName: string;
  domain: string;
  /** ISO-дата формирования. */
  generatedAt: string;
  /** Человекочитаемый период данных, например «за 90 дней». */
  periodLabel: string;
  scores: readonly ProjectSummaryScore[];
  /** Уже отсортированные top-N находки (critical → warning → info). */
  findings: readonly ProjectSummaryFinding[];
  neuroEngines: readonly ProjectSummaryNeuroEngine[];
  topSourceDomains: readonly ProjectSummarySourceDomain[];
  openTodoCount: number;
  runs: readonly ProjectSummaryRun[];
}

const SEVERITY_LABELS: Record<string, string> = {
  critical: "критично",
  warning: "важно",
  info: "инфо",
};

const pct = (value: number | null): string =>
  value === null ? "н/д" : `${Math.round(value * 100)}%`;

const num = (value: number | null, digits = 1): string =>
  value === null ? "н/д" : value.toFixed(digits);

export function buildProjectSummaryDocument(input: ProjectSummaryInput): DocxDocument {
  const blocks: DocxBlock[] = [
    { type: "heading", level: 1, text: `SEO-отчёт проекта: ${input.projectName}` },
    {
      type: "paragraph",
      text: `Домен: ${input.domain} · Сформирован: ${input.generatedAt.slice(0, 10)} · Данные: ${input.periodLabel}`,
    },
    { type: "heading", level: 2, text: "Сводка скоров" },
    {
      type: "table",
      header: ["Метрика", "Значение"],
      rows: input.scores.map((score) => [
        score.label,
        score.value === null ? "н/д" : `${Math.round(score.value)}`,
      ]),
    },
  ];

  if (input.findings.length > 0) {
    blocks.push({ type: "heading", level: 2, text: "Находки" });
    blocks.push(
      {
        type: "table",
        header: ["Важность", "Правило", "URL"],
        rows: input.findings.map((finding) => [
          SEVERITY_LABELS[finding.severity] ?? finding.severity,
          finding.title || finding.ruleId,
          finding.url ?? "—",
        ]),
      },
    );
  } else {
    blocks.push({
      type: "paragraph",
      text: "Находок в последнем аудите нет или аудит ещё не проводился.",
    });
  }

  if (input.neuroEngines.length > 0) {
    blocks.push({ type: "heading", level: 2, text: "Нейро-видимость (AI-поиск)" });
    blocks.push({
      type: "table",
      header: ["Движок", "Проверок", "Упоминания", "Цитирования", "GEO Rank", "Тональность"],
      rows: input.neuroEngines.map((engine) => [
        engine.engine,
        String(engine.checks),
        pct(engine.mentionRate),
        pct(engine.citationRate),
        num(engine.geoRank, 0),
        engine.sentimentAvg === null ? "н/д" : num(engine.sentimentAvg, 2),
      ]),
    });
  }

  if (input.topSourceDomains.length > 0) {
    blocks.push({ type: "heading", level: 2, text: "Топ источников цитирований" });
    blocks.push({
      type: "table",
      header: ["Домен", "Цитирований"],
      rows: input.topSourceDomains.map((d) => [d.domain, String(d.citations)]),
    });
  }

  blocks.push({ type: "heading", level: 2, text: "Приложение" });
  blocks.push({
    type: "paragraph",
    text: `Открытых задач в TO DO: ${input.openTodoCount}. Прогонов за период: ${input.runs.length}.`,
  });
  for (const run of input.runs.slice(0, 20)) {
    blocks.push({
      type: "bullet",
      text: `${run.createdAt.slice(0, 10)} · ${run.toolId} · ${run.status}`,
    });
  }

  return { blocks };
}
