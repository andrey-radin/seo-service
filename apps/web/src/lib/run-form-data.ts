import {
  listNeuroPromptSets,
  listNeuroPrompts,
  listProjectKeywordSets,
  listRegions,
  type Database,
} from "@seo/db";
import type {
  KeywordSetChoice,
  PromptSetChoice,
  RegionChoice,
} from "./run-form-spec";

/**
 * Данные для формы запуска: справочник регионов (с человеческими названиями)
 * и наборы фраз/промптов по проектам. Загружаются на сервере, чтобы форма не
 * просила пользователя вводить коды и UUID вручную.
 */
export interface RunFormOptions {
  regions: RegionChoice[];
  keywordSetsByProject: Record<string, KeywordSetChoice[]>;
  promptSetsByProject: Record<string, PromptSetChoice[]>;
}

/** Сколько промптов в наборе реально используется для сметы (кап 20 в API). */
const PROMPT_COUNT_CAP = 20;

export async function loadRunFormOptions(
  db: Database,
  projects: readonly { id: string }[],
): Promise<RunFormOptions> {
  const regionRows = await listRegions(db);

  const seen = new Set<string>();
  const regions: RegionChoice[] = [];
  for (const row of regionRows) {
    if (row.engine !== "yandex" || seen.has(row.code)) continue;
    seen.add(row.code);
    regions.push({ code: row.code, name: row.nameRu });
  }
  // Москва — первой, остальные по алфавиту.
  regions.sort((left, right) => {
    if (left.code === "213") return -1;
    if (right.code === "213") return 1;
    return left.name.localeCompare(right.name, "ru");
  });
  // На случай пустого справочника — рабочий минимум.
  if (regions.length === 0) {
    regions.push({ code: "213", name: "Москва" }, { code: "2", name: "Санкт-Петербург" });
  }

  const keywordSetsByProject: Record<string, KeywordSetChoice[]> = {};
  const promptSetsByProject: Record<string, PromptSetChoice[]> = {};

  await Promise.all(
    projects.map(async (project) => {
      const keywordSets = await listProjectKeywordSets(db, project.id);
      keywordSetsByProject[project.id] = keywordSets.map((set) => ({
        id: set.id,
        name: set.name,
        keywordCount: set.keywordCount,
      }));

      const promptSets = await listNeuroPromptSets(db, project.id);
      promptSetsByProject[project.id] = await Promise.all(
        promptSets.map(async (set) => {
          const prompts = await listNeuroPrompts(db, set.id, PROMPT_COUNT_CAP);
          return { id: set.id, name: set.name, promptCount: prompts.length };
        }),
      );
    }),
  );

  return { regions, keywordSetsByProject, promptSetsByProject };
}
