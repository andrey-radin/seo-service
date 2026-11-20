import { and, asc, desc, eq, gte, inArray } from "drizzle-orm";
import type { Database } from "../client";
import { aiChecks, neuroPrompts, neuroPromptSets, type AiCheckSource } from "../schema/index";

/**
 * F-T2-18 §13.3–13.6: промпт-наборы и накопленная база `ai_checks`.
 *
 * `ai_checks` — append-only: каждая проверка остаётся навсегда, агрегаты
 * считаются отдельно (F-T2-19). Поэтому здесь нет update/delete.
 */

export interface NeuroPromptSetRow {
  id: string;
  projectId: string;
  name: string;
  brand: string;
  domain: string;
  competitors: string[];
  region: string | null;
  language: string;
}

export interface NeuroPromptRow {
  id: string;
  setId: string;
  text: string;
  intentTag: string | null;
  priority: number;
}

export interface NeuroPromptSetRecord {
  projectId: string;
  name: string;
  brand: string;
  domain: string;
  competitors?: readonly string[];
  region?: string | null;
  language?: string;
}

export interface NeuroPromptRecord {
  text: string;
  intentTag?: string | null;
  priority?: number;
}

export async function findNeuroPromptSet(
  db: Database,
  projectId: string,
  name: string,
): Promise<NeuroPromptSetRow | null> {
  const rows = await db
    .select({
      id: neuroPromptSets.id,
      projectId: neuroPromptSets.projectId,
      name: neuroPromptSets.name,
      brand: neuroPromptSets.brand,
      domain: neuroPromptSets.domain,
      competitors: neuroPromptSets.competitors,
      region: neuroPromptSets.region,
      language: neuroPromptSets.language,
    })
    .from(neuroPromptSets)
    .where(and(eq(neuroPromptSets.projectId, projectId), eq(neuroPromptSets.name, name)))
    .limit(1);
  return rows[0] ?? null;
}

export async function getNeuroPromptSet(
  db: Database,
  setId: string,
): Promise<NeuroPromptSetRow | null> {
  const rows = await db
    .select({
      id: neuroPromptSets.id,
      projectId: neuroPromptSets.projectId,
      name: neuroPromptSets.name,
      brand: neuroPromptSets.brand,
      domain: neuroPromptSets.domain,
      competitors: neuroPromptSets.competitors,
      region: neuroPromptSets.region,
      language: neuroPromptSets.language,
    })
    .from(neuroPromptSets)
    .where(eq(neuroPromptSets.id, setId))
    .limit(1);
  return rows[0] ?? null;
}

export async function createNeuroPromptSet(
  db: Database,
  record: NeuroPromptSetRecord,
): Promise<string> {
  const rows = await db
    .insert(neuroPromptSets)
    .values({
      projectId: record.projectId,
      name: record.name,
      brand: record.brand,
      domain: record.domain,
      competitors: [...(record.competitors ?? [])],
      region: record.region ?? null,
      language: record.language ?? "ru",
    })
    .returning({ id: neuroPromptSets.id });
  const id = rows[0]?.id;
  if (!id) throw new Error("не удалось создать нейро-набор промптов");
  return id;
}

/**
 * Добавляет только отсутствующие промпты и возвращает весь набор.
 * Дубли по тексту не создаются: иначе база проверок размножалась бы копиями.
 */
export async function upsertNeuroPrompts(
  db: Database,
  setId: string,
  prompts: readonly NeuroPromptRecord[],
): Promise<NeuroPromptRow[]> {
  const existing = await db
    .select({
      id: neuroPrompts.id,
      setId: neuroPrompts.setId,
      text: neuroPrompts.text,
      intentTag: neuroPrompts.intentTag,
      priority: neuroPrompts.priority,
    })
    .from(neuroPrompts)
    .where(eq(neuroPrompts.setId, setId));

  const byText = new Map(existing.map((row) => [row.text, row]));
  const missing = prompts.filter((prompt) => !byText.has(prompt.text.trim()));
  if (missing.length > 0) {
    await db.insert(neuroPrompts).values(
      missing.map((prompt, index) => ({
        setId,
        text: prompt.text.trim(),
        intentTag: prompt.intentTag ?? null,
        priority: prompt.priority ?? index,
      })),
    );
  }

  return db
    .select({
      id: neuroPrompts.id,
      setId: neuroPrompts.setId,
      text: neuroPrompts.text,
      intentTag: neuroPrompts.intentTag,
      priority: neuroPrompts.priority,
    })
    .from(neuroPrompts)
    .where(eq(neuroPrompts.setId, setId))
    .orderBy(asc(neuroPrompts.priority), asc(neuroPrompts.text));
}

export async function listNeuroPrompts(
  db: Database,
  setId: string,
  limit = 20,
): Promise<NeuroPromptRow[]> {
  return db
    .select({
      id: neuroPrompts.id,
      setId: neuroPrompts.setId,
      text: neuroPrompts.text,
      intentTag: neuroPrompts.intentTag,
      priority: neuroPrompts.priority,
    })
    .from(neuroPrompts)
    .where(eq(neuroPrompts.setId, setId))
    .orderBy(asc(neuroPrompts.priority), asc(neuroPrompts.text))
    .limit(limit);
}

export interface AiCheckRecord {
  promptId: string;
  engine: string;
  region: string | null;
  device?: string;
  checkedAt?: Date;
  answerRef: string | null;
  screenshotRef: string | null;
  answerText: string | null;
  sources: readonly AiCheckSource[];
  brandMentions: Record<string, unknown>;
  competitorMentions: Record<string, unknown>;
  fanoutQueries: readonly string[];
  siteCited: boolean;
  siteSourcePosition: number | null;
  status: string;
  sessionId?: string | null;
}

export interface AiCheckRow {
  id: string;
  promptId: string;
  promptText: string;
  engine: string;
  region: string | null;
  checkedAt: Date;
  answerRef: string | null;
  screenshotRef: string | null;
  answerText: string | null;
  sources: AiCheckSource[];
  siteCited: boolean;
  siteSourcePosition: number | null;
  status: string;
  sessionId: string | null;
}

export async function saveAiChecks(
  db: Database,
  records: readonly AiCheckRecord[],
): Promise<number> {
  if (records.length === 0) return 0;
  await db.insert(aiChecks).values(
    records.map((record) => ({
      promptId: record.promptId,
      engine: record.engine,
      region: record.region,
      device: record.device ?? "desktop",
      ...(record.checkedAt ? { checkedAt: record.checkedAt } : {}),
      answerRef: record.answerRef,
      screenshotRef: record.screenshotRef,
      answerText: record.answerText,
      sources: [...record.sources],
      brandMentions: record.brandMentions,
      competitorMentions: record.competitorMentions,
      fanoutQueries: [...record.fanoutQueries],
      siteCited: record.siteCited,
      siteSourcePosition: record.siteSourcePosition,
      status: record.status,
      sessionId: record.sessionId ?? null,
    })),
  );
  return records.length;
}

export interface ListAiChecksQuery {
  projectId: string;
  setId?: string;
  engines?: readonly string[];
  since?: Date;
  limit?: number;
}

/** Проверки проекта, свежие сверху (join через набор промптов). */
export async function listAiChecks(
  db: Database,
  query: ListAiChecksQuery,
): Promise<AiCheckRow[]> {
  const filters = [eq(neuroPromptSets.projectId, query.projectId)];
  if (query.setId) filters.push(eq(neuroPrompts.setId, query.setId));
  if (query.engines && query.engines.length > 0) {
    filters.push(inArray(aiChecks.engine, [...query.engines]));
  }
  if (query.since) {
    filters.push(gte(aiChecks.checkedAt, query.since));
  }

  const rows = await db
    .select({
      id: aiChecks.id,
      promptId: aiChecks.promptId,
      promptText: neuroPrompts.text,
      engine: aiChecks.engine,
      region: aiChecks.region,
      checkedAt: aiChecks.checkedAt,
      answerRef: aiChecks.answerRef,
      screenshotRef: aiChecks.screenshotRef,
      answerText: aiChecks.answerText,
      sources: aiChecks.sources,
      siteCited: aiChecks.siteCited,
      siteSourcePosition: aiChecks.siteSourcePosition,
      status: aiChecks.status,
      sessionId: aiChecks.sessionId,
    })
    .from(aiChecks)
    .innerJoin(neuroPrompts, eq(neuroPrompts.id, aiChecks.promptId))
    .innerJoin(neuroPromptSets, eq(neuroPromptSets.id, neuroPrompts.setId))
    .where(and(...filters))
    .orderBy(desc(aiChecks.checkedAt))
    .limit(query.limit ?? 500);

  return rows;
}
