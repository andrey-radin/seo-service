import { buildQuickWins } from "@seo/core";
import { listPositionSnapshots, listStrategyRecommendations, type Actor, type Database } from "@seo/db";
import { RULE_LABELS } from "./audit-labels";
import { CHAT_LIMITS } from "./chat-spec";
import { formatMskDate } from "./datetime";
import { isPageUrl } from "./page-audit";
import { recommendationView, type RecommendationRow } from "./recommendations-dto";

export interface GrowthPriority {
  id: string;
  label: string;
  title: string;
  reason: string;
  period: string;
  action: string;
  url: string | null;
  itemId: string | null;
}

const actions: Record<string, string> = {
  audit_finding: "Сверьте находку с последним аудитом и проверьте план работ.",
  fix_blocking_gate: "Откройте материал и исправьте замечания перед публикацией.",
  publication_failure: "Проверьте причину сбоя в истории публикации.",
  publication_verification: "Сверьте опубликованную страницу с последней версией.",
  refresh_candidate: "Проверьте актуальность текста и источников.",
};

function recommendation(row: RecommendationRow): GrowthPriority {
  const view = recommendationView(row);
  const { url, observedAt, ruleId, count, severity } = row.data;
  const date = typeof observedAt === "string" && Number.isFinite(Date.parse(observedAt)) ? observedAt : view.createdAt;
  const rule = view.type === "audit_finding" && typeof ruleId === "string" ? RULE_LABELS[ruleId] : null;
  return {
    id: view.id, label: `P${view.priority}`, title: rule || view.title,
    reason: rule && isPageUrl(url) && typeof count === "number"
      ? `${severity === "critical" ? "Критичная проблема" : "Замечание аудита"}. Число находок — ${count}.`
      : view.rationale,
    period: `${formatMskDate(date)}${view.expiresAt ? ` · актуально до ${formatMskDate(view.expiresAt)}` : ""}`,
    action: actions[view.type] ?? "Проверьте исходные данные и определите следующий шаг.",
    url: isPageUrl(url) ? url : null, itemId: view.itemId,
  };
}

export async function loadGrowthPriorities(db: Database, actor: Actor, projectId: string) {
  const now = new Date();
  // Репозиторий рекомендаций проверяет доступ к проекту до чтения позиций.
  const rows = await listStrategyRecommendations(db, actor, { workspaceId: actor.workspaceId, projectId, now, limit: 500 });
  const snapshots = await listPositionSnapshots(db, { projectId, now, windowDays: 56 });
  const { wins } = buildQuickWins(snapshots, { now, windowDays: 56, maxWins: 500 });
  const quick: GrowthPriority[] = wins.filter((win) => isPageUrl(win.url)).map((win) => ({
    id: ["position", win.keywordId, win.engine, win.region, win.device].join("|"),
    label: `Место ${win.position}`, title: win.phrase,
    reason: `${win.engine} · регион ${win.region} · ${win.device}. Запрос близок к первой десятке.` +
      (win.previousPosition == null ? "" : ` Предыдущее место — ${win.previousPosition}.`),
    period: "Мониторинг за 56 дней",
    action: "Сверьте заголовок и содержание страницы с поисковым запросом.",
    url: win.url, itemId: null,
  }));
  return [
    ...rows.filter((row) => row.priority === 1).map(recommendation),
    ...quick,
    ...rows.filter((row) => row.priority !== 1).map(recommendation),
  ];
}

export function growthQuestion(priority: GrowthPriority) {
  const { label, title, period, url, reason, itemId } = priority;
  return ["Почему это важно и что сделать в первую очередь?", label, itemId && `Материал ${itemId}`,
    title, period, url, reason].filter(Boolean).join(" · ").slice(0, CHAT_LIMITS.maxQuestion);
}
