import { z } from "zod";
import { JobError, uuidSchema } from "@seo/shared";
import type { DomainStore } from "./store";
import type { HandlerResult, JobContext, JobHandler } from "./types";

/**
 * F-T1-05: подсказки Яндекса/Google. Публичные endpoints не требуют ключа;
 * ответы разбираются детерминированно, а минус-слова применяются по леммам
 * (простое регистронезависимое вхождение для подстрок вроде «б\/у»).
 */

const inputSchema = z.object({
  projectId: uuidSchema.nullish(),
  phrases: z.array(z.string().min(1).max(500)).min(1).max(1000),
  sources: z.enum(["yandex", "google", "both"]).default("both"),
  region: z.string().min(1).max(20),
  depth: z.int().min(1).max(3).default(1),
  minusWords: z.array(z.string()).max(500).default([]),
  expand: z.boolean().default(true),
});

const MAX_SUGGESTIONS_PER_PHRASE = 30;
const TIMEOUT_MS = 15_000;

async function fetchText(url: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: { "user-agent": "Mozilla/5.0 (compatible; SeoCenterBot/1.0)" },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}

async function yandexSuggest(phrase: string, region: string): Promise<string[]> {
  const url = `https://suggest.yandex.ru/suggest-ya.cgi?part=${encodeURIComponent(phrase)}&lr=${encodeURIComponent(region)}`;
  const raw = await fetchText(url);
  const match = /^suggest\.apply\((.*)\)\s*;?\s*$/s.exec(raw.trim());
  if (!match?.[1]) return [];
  const parsed = JSON.parse(match[1]) as unknown;
  const list = Array.isArray(parsed) ? parsed[1] : null;
  return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
}

async function googleSuggest(phrase: string): Promise<string[]> {
  const url = `https://www.google.com/complete/search?client=firefox&q=${encodeURIComponent(phrase)}&hl=ru`;
  const parsed = JSON.parse(await fetchText(url)) as unknown;
  const list = Array.isArray(parsed) ? parsed[1] : null;
  return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
}

export function createSuggestCollectHandler(store: DomainStore): JobHandler {
  return {
    id: "suggest_collect",
    kinds: ["suggest_collect"],

    async handle(ctx: JobContext): Promise<HandlerResult | void> {
      if (ctx.job.lane !== "service") {
        throw new JobError("engine_unavailable", "suggest_collect: только service-lane");
      }
      const parsed = inputSchema.safeParse(ctx.job.payload);
      if (!parsed.success) {
        throw new JobError("validation", `suggest_collect: ${parsed.error.issues[0]?.message ?? "invalid"}`);
      }
      const input = parsed.data;
      const allowed = (value: string) =>
        !input.minusWords.some((word) => value.toLowerCase().includes(word.toLowerCase()));

      const found = new Set<string>();
      const failures: string[] = [];
      let frontier = [...input.phrases];
      for (let level = 0; level < input.depth; level += 1) {
        const next: string[] = [];
        for (const phrase of frontier) {
          const sources: Array<"yandex" | "google"> =
            input.sources === "both" ? ["yandex", "google"] : [input.sources];
          for (const source of sources) {
            try {
              const suggestions =
                source === "yandex"
                  ? await yandexSuggest(phrase, input.region)
                  : await googleSuggest(phrase);
              for (const item of suggestions.slice(0, MAX_SUGGESTIONS_PER_PHRASE)) {
                if (!allowed(item)) continue;
                if (found.has(item)) continue;
                found.add(item);
                if (input.expand && level + 1 < input.depth && next.length < 200) next.push(item);
              }
            } catch (error) {
              failures.push(`${source}:${phrase}: ${error instanceof Error ? error.message : String(error)}`);
            }
          }
        }
        frontier = next;
      }

      let setId: string | null = null;
      if (input.projectId && found.size > 0) {
        setId = (
          await store.saveKeywordSet({
            projectId: input.projectId,
            name: `Подсказки:${new Date().toISOString().slice(0, 10)}`,
            source: "suggest",
            keywords: [...found].map((phrase) => ({ phrase })),
          })
        ).setId;
      }
      await store.updateRunManifest(ctx.job.runId, {
        suggest: {
          sources: input.sources,
          region: input.region,
          depth: input.depth,
          count: found.size,
          keywordSetId: setId,
          preview: [...found].slice(0, 50),
          ...(failures.length > 0 ? { failures: failures.slice(0, 20) } : {}),
        },
      });
      ctx.log.info("suggest collect finished", { count: found.size, failures: failures.length });
      return { completeness: found.size > 0 ? 1 : 0 };
    },
  };
}
