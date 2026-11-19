import { desc, eq } from "drizzle-orm";
import type { Database } from "../client";
import { dictionaries } from "../schema/index";

/**
 * Справочники §5.2: закрытый набор kind (CHECK в БД), версионируются новой
 * строкой, а не правкой существующей (§28.22).
 */

export type DictionaryKind =
  | "intent_markers"
  | "commercial_signals"
  | "stopwords"
  | "ai_bots"
  | "aggregator_domains"
  | "topvisor_column_synonyms";

export interface DictionaryRow<K extends DictionaryKind = DictionaryKind> {
  kind: K;
  version: string;
  entries: unknown;
}

/** Последняя версия справочника (по убыванию version). */
export async function getDictionary<K extends DictionaryKind>(
  db: Database,
  kind: K,
): Promise<DictionaryRow<K> | null> {
  const rows = await db
    .select({
      kind: dictionaries.kind,
      version: dictionaries.version,
      entries: dictionaries.entries,
    })
    .from(dictionaries)
    .where(eq(dictionaries.kind, kind))
    .orderBy(desc(dictionaries.version))
    .limit(1);
  const row = rows[0];
  return row ? { kind, version: row.version, entries: row.entries } : null;
}
