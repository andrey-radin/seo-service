import { estimateTokens } from "./budget";
import { sanitizeUntrusted } from "./untrusted";

/**
 * §9.8: отбор evidence для LLM-нарратива.
 *
 * Модель не должна получать «весь аудит»: контекст ограничен, а длинный промпт
 * размывает приоритеты. Поэтому находки отбираются детерминированно:
 *  - ранг = вес severity × impact из манифеста правил (impact 1..5);
 *  - на правило — не больше 3 примеров страниц, каждый ≤500 символов;
 *  - общий бюджет токенов из `context_window` модели: что не влезло — честно
 *    считается отброшенным, а не подмешивается молча.
 *
 * Функция чистая: один и тот же вход → один и тот же отбор (это важно для
 * повторяемости отчёта и для сравнения прогонов при смене промпта).
 */

export const EVIDENCE_LIMITS = {
  maxFindings: 20,
  maxExamplesPerFinding: 3,
  /** §9.8: url + фрагмент ≤ 500 символов на пример. */
  maxExampleChars: 500,
  defaultImpact: 3,
  maxImpact: 5,
} as const;

const SEVERITY_WEIGHT: Record<string, number> = {
  critical: 3,
  warning: 2,
  info: 1,
};

export interface EvidenceFinding {
  /** Идентификатор правила: по нему идёт дедупликация и ссылка модели. */
  ruleId: string;
  severity: string;
  /** Impact правила из `rules-manifest.json`; отсутствует — берётся средний. */
  impact?: number;
  /** Сколько страниц затронуто — вторичный ключ ранжирования. */
  affected?: number;
  /** Примеры: URL и/или короткий фрагмент. */
  examples?: readonly string[];
}

export interface EvidenceItem {
  ruleId: string;
  severity: string;
  impact: number;
  affected: number;
  rank: number;
  examples: string[];
  /** Примеры были обрезаны по лимиту символов. */
  examplesTruncated: number;
}

export interface EvidenceSelection {
  items: EvidenceItem[];
  /** Находок было на входе (после дедупликации по правилу). */
  candidates: number;
  /** Не влезли в лимит количества. */
  droppedByCount: number;
  /** Не влезли в бюджет токенов. */
  droppedByBudget: number;
  /** Оценка токенов отрендеренного отбора. */
  estimatedTokens: number;
  tokenBudget: number;
}

function clampImpact(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return EVIDENCE_LIMITS.defaultImpact;
  return Math.min(EVIDENCE_LIMITS.maxImpact, Math.max(1, Math.round(value)));
}

function rankOf(finding: EvidenceFinding): number {
  const weight = SEVERITY_WEIGHT[finding.severity] ?? SEVERITY_WEIGHT.info!;
  return weight * clampImpact(finding.impact);
}

/**
 * Дедупликация по правилу: аудит отдаёт по находке на страницу, а модели нужна
 * одна строка «правило → сколько страниц → 3 примера». Примеры объединяются в
 * порядке поступления (URL стабильны), `affected` берётся максимальным.
 */
function mergeByRule(findings: readonly EvidenceFinding[]): Map<string, EvidenceFinding & { examples: string[] }> {
  const merged = new Map<string, EvidenceFinding & { examples: string[] }>();
  for (const finding of findings) {
    const existing = merged.get(finding.ruleId);
    if (!existing) {
      merged.set(finding.ruleId, {
        ...finding,
        examples: [...(finding.examples ?? [])],
      });
      continue;
    }
    existing.affected = Math.max(existing.affected ?? 0, finding.affected ?? 0);
    existing.impact = Math.max(existing.impact ?? 0, finding.impact ?? 0) || existing.impact;
    if (existing.severity !== "critical" && finding.severity === "critical") {
      existing.severity = finding.severity;
    } else if (existing.severity === "info" && finding.severity === "warning") {
      existing.severity = finding.severity;
    }
    for (const example of finding.examples ?? []) {
      if (!existing.examples.includes(example)) existing.examples.push(example);
    }
  }
  return merged;
}

export function selectEvidence(
  findings: readonly EvidenceFinding[],
  options: { maxFindings?: number; tokenBudget?: number } = {},
): EvidenceSelection {
  const maxFindings = options.maxFindings ?? EVIDENCE_LIMITS.maxFindings;
  const tokenBudget = options.tokenBudget ?? Number.POSITIVE_INFINITY;

  const merged = mergeByRule(findings);
  const ranked = [...merged.values()]
    .map((finding) => ({
      finding,
      rank: rankOf(finding),
      affected: finding.affected ?? 0,
    }))
    .sort(
      (left, right) =>
        right.rank - left.rank ||
        right.affected - left.affected ||
        left.finding.ruleId.localeCompare(right.finding.ruleId),
    );

  const items: EvidenceItem[] = [];
  let droppedByCount = 0;
  let droppedByBudget = 0;
  // Текущий расход бюджета: считаем инкрементально, чтобы не пересобирать
  // весь блок на каждом кандидате.
  let usedTokens = 0;

  for (const { finding, rank, affected } of ranked) {
    if (items.length >= maxFindings) {
      droppedByCount += 1;
      continue;
    }

    let examplesTruncated = 0;
    const examples = finding.examples
      .slice(0, EVIDENCE_LIMITS.maxExamplesPerFinding)
      .map((example) => {
        const sanitized = sanitizeUntrusted(example, EVIDENCE_LIMITS.maxExampleChars);
        if (sanitized.truncated) examplesTruncated += 1;
        return sanitized.text.replace(/\s+/g, " ").trim();
      });

    const candidate: EvidenceItem = {
      ruleId: finding.ruleId,
      severity: finding.severity,
      impact: clampImpact(finding.impact),
      affected,
      rank,
      examples,
      examplesTruncated,
    };

    const candidateTokens = estimateTokens(renderEvidenceItem(candidate));
    if (usedTokens + candidateTokens > tokenBudget) {
      droppedByBudget += 1;
      continue;
    }
    usedTokens += candidateTokens;
    items.push(candidate);
  }

  return {
    items,
    candidates: ranked.length,
    droppedByCount,
    droppedByBudget,
    estimatedTokens: estimateTokens(renderEvidence(items)),
    tokenBudget,
  };
}

/** Одна строка отбора: правило, важность, охват, примеры. */
export function renderEvidenceItem(item: EvidenceItem): string {
  const head = `- ${item.ruleId} (${item.severity}, impact ${item.impact}, страниц ${item.affected})`;
  if (item.examples.length === 0) return `${head}: примеров нет`;
  return `${head}: ${item.examples.join(" | ")}`;
}

export function renderEvidence(items: readonly EvidenceItem[]): string {
  if (items.length === 0) return "Находок нет.";
  return items.map(renderEvidenceItem).join("\n");
}
