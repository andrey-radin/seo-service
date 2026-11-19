import type { Database } from "../client";
import { keywordSets, keywords } from "../schema/index";

/**
 * Наборы ключевых фраз (§5.4): F-T1-06 сохраняет результат лемма-группировки
 * как `keyword_sets` + `keywords`. Источник — `manual` для инструмента, который
 * группирует присланный список.
 */

export interface KeywordInsert {
  phrase: string;
  /** Маска лемм — ключ группировки; пишется в `keywords.lemma_key`. */
  lemmaKey?: string | null;
}

export interface SaveKeywordSetInput {
  projectId: string;
  name: string;
  source?: "manual" | "import" | "suggest" | "wordstat" | "webmaster" | "gsc" | "competitor";
  keywords: readonly KeywordInsert[];
}

export interface SavedKeywordSet {
  setId: string;
  inserted: number;
}

const CHUNK = 1_000;

export async function saveKeywordSet(
  db: Database,
  input: SaveKeywordSetInput,
): Promise<SavedKeywordSet> {
  return db.transaction(async (tx) => {
    const [set] = await tx
      .insert(keywordSets)
      .values({
        projectId: input.projectId,
        name: input.name,
        source: input.source ?? "manual",
      })
      .returning({ id: keywordSets.id });
    if (!set) throw new Error("keyword set insert returned no row");

    let inserted = 0;
    for (let offset = 0; offset < input.keywords.length; offset += CHUNK) {
      const chunk = input.keywords.slice(offset, offset + CHUNK);
      if (chunk.length === 0) continue;
      const rows = await tx
        .insert(keywords)
        .values(
          chunk.map((entry) => ({
            setId: set.id,
            phrase: entry.phrase,
            lemmaKey: entry.lemmaKey ?? null,
          })),
        )
        // Уникальность (set, md5(lower(phrase)), region, engine): повтор фразы
        // внутри одного набора — не ошибка, а дубль, который отбрасываем.
        .onConflictDoNothing()
        .returning({ id: keywords.id });
      inserted += rows.length;
    }

    return { setId: set.id, inserted };
  });
}
