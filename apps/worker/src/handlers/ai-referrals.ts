import { normalizeHostname } from "@seo/shared";
import type { MetrikaRefererRow } from "@seo/integrations";

/**
 * Трафик из ИИ-ассистентов по referer-домену: сколько визитов и пользователей
 * пришло из ChatGPT, Perplexity, Алисы и т.п. за период.
 *
 * Это единственный честный разрез без выдуманных данных: домен referer виден в
 * Метрике, а приложения ассистентов часто не передают referer и в отчёт не
 * попадают (это фиксируется заметкой).
 */

export interface AiSourceDefinition {
  id: string;
  labelRu: string;
  /** Регистрируемые хосты (сравнение по суффиксу). */
  hosts: readonly string[];
}

export const AI_REFERRAL_SOURCES: readonly AiSourceDefinition[] = [
  { id: "chatgpt", labelRu: "ChatGPT", hosts: ["chatgpt.com", "chat.openai.com", "openai.com"] },
  { id: "perplexity", labelRu: "Perplexity", hosts: ["perplexity.ai"] },
  { id: "gemini", labelRu: "Gemini", hosts: ["gemini.google.com", "bard.google.com"] },
  { id: "copilot", labelRu: "Copilot", hosts: ["copilot.microsoft.com", "bing.com"] },
  { id: "claude", labelRu: "Claude", hosts: ["claude.ai", "anthropic.com"] },
  { id: "alisa", labelRu: "Алиса", hosts: ["alice.yandex.ru", "alice.yandex.com", "ya.ru"] },
  { id: "deepseek", labelRu: "DeepSeek", hosts: ["deepseek.com"] },
  { id: "qwen", labelRu: "Qwen", hosts: ["qwen.ai", "chat.qwen.ai"] },
  { id: "gigachat", labelRu: "GigaChat", hosts: ["gigachat.devices.sberbank.ru", "giga.chat"] },
] as const;

export interface AiReferralSource {
  id: string;
  labelRu: string;
  visits: number;
  users: number;
  /** Доля визитов источника от всех referer-визитов периода. */
  share: number;
  topReferers: string[];
}

export interface AiReferralReport {
  checkedAt: string;
  periodDays: number;
  counterId: string | null;
  status: "ok" | "unavailable";
  sources: AiReferralSource[];
  totals: {
    referralVisits: number;
    aiVisits: number;
    aiUsers: number;
    aiShare: number;
    sourcesMatched: number;
  };
  notes: string[];
}

function hostOf(raw: string): string | null {
  try {
    const url = raw.includes("://") ? new URL(raw) : new URL(`https://${raw}`);
    const host = normalizeHostname(url.hostname);
    return host || null;
  } catch {
    return null;
  }
}

function matches(host: string, candidate: string): boolean {
  return host === candidate || host.endsWith(`.${candidate}`);
}

/** Источник ИИ по домену referer; null — обычный сайт или пустой referer. */
export function aiSourceOf(referer: string): AiSourceDefinition | null {
  const host = hostOf(referer);
  if (!host) return null;
  for (const source of AI_REFERRAL_SOURCES) {
    if (source.hosts.some((candidate) => matches(host, candidate))) return source;
  }
  return null;
}

export function buildAiReferralReport(
  rows: readonly MetrikaRefererRow[],
  options: {
    periodDays: number;
    counterId?: string | null;
    now?: () => Date;
  },
): AiReferralReport {
  const now = options.now?.() ?? new Date();
  const bySource = new Map<string, {
    definition: AiSourceDefinition;
    visits: number;
    users: number;
    referers: Map<string, number>;
  }>();
  let referralVisits = 0;

  for (const row of rows) {
    const visits = Number.isFinite(row.visits) ? Math.max(0, row.visits) : 0;
    const users = Number.isFinite(row.users) ? Math.max(0, row.users) : 0;
    referralVisits += visits;
    const source = aiSourceOf(row.referer);
    if (!source) continue;
    const entry = bySource.get(source.id) ?? {
      definition: source,
      visits: 0,
      users: 0,
      referers: new Map<string, number>(),
    };
    entry.visits += visits;
    entry.users += users;
    entry.referers.set(row.referer, (entry.referers.get(row.referer) ?? 0) + visits);
    bySource.set(source.id, entry);
  }

  const aiVisits = [...bySource.values()].reduce((sum, entry) => sum + entry.visits, 0);
  const aiUsers = [...bySource.values()].reduce((sum, entry) => sum + entry.users, 0);
  const share = (part: number): number =>
    referralVisits === 0 ? 0 : Math.round((part / referralVisits) * 10_000) / 10_000;

  const sources: AiReferralSource[] = [...bySource.values()]
    .map((entry) => ({
      id: entry.definition.id,
      labelRu: entry.definition.labelRu,
      visits: entry.visits,
      users: entry.users,
      share: share(entry.visits),
      topReferers: [...entry.referers.entries()]
        .sort((left, right) => right[1] - left[1])
        .slice(0, 3)
        .map(([referer]) => referer),
    }))
    .sort((left, right) => right.visits - left.visits || left.id.localeCompare(right.id));

  const notes: string[] = [
    "источник определяется по домену referer из Яндекс.Метрики",
    "приложения ассистентов могут не передавать referer — такой трафик не виден",
  ];
  if (rows.length === 0) {
    notes.push("Метрика не вернула referer-источников за период");
  } else if (sources.length === 0) {
    notes.push("переходов из ИИ-ассистентов за период не найдено");
  }
  if (options.counterId == null) notes.push("счётчик Метрики не подключён");

  return {
    checkedAt: now.toISOString(),
    periodDays: options.periodDays,
    counterId: options.counterId ?? null,
    status: options.counterId == null ? "unavailable" : "ok",
    sources,
    totals: {
      referralVisits,
      aiVisits,
      aiUsers,
      aiShare: share(aiVisits),
      sourcesMatched: sources.length,
    },
    notes,
  };
}

export function buildAiReferralCsv(report: AiReferralReport): string {
  const header = ["source", "label", "visits", "users", "share", "top_referers"];
  const rows = report.sources.map((source) => [
    source.id,
    source.labelRu,
    String(source.visits),
    String(source.users),
    source.share.toFixed(4),
    source.topReferers.join(" "),
  ]);
  const escape = (value: string): string =>
    /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
  return [header, ...rows].map((row) => row.map(escape).join(",")).join("\n") + "\n";
}
