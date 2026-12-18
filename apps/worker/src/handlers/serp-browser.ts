import { JobError } from "@seo/shared";
import { createSerpTransport } from "../browser/serp-transport";
import type { SerpHandlerOptions } from "./serp-core";
import type { JobContext } from "./types";

/**
 * Общий SERP-browser для browser-lane обработчиков, которым нужна выдача
 * (ТЗ, оценка оптимизации, конкуренты, кластеризация, индексация).
 *
 * Без capability-флага `SERP_BROWSER_ENABLED` и без фикстур честно отказывает
 * `engine_unavailable`; транспорт закрывается в `finally` вызывающего.
 */
export interface SerpBrowserHandle {
  options: SerpHandlerOptions;
  close: () => Promise<void>;
}

export async function withSerpBrowser(
  ctx: JobContext,
  options: SerpHandlerOptions = {},
): Promise<SerpBrowserHandle> {
  const noopClose = async (): Promise<void> => undefined;
  if (ctx.job.lane !== "browser" || options.fixtures) {
    return { options, close: noopClose };
  }
  if (ctx.env.SERP_BROWSER_ENABLED !== true) {
    throw new JobError(
      "engine_unavailable",
      "serp: browser-метод выключен (SERP_BROWSER_ENABLED=false) — используйте method=cloud или включите браузерный SERP",
    );
  }
  const transport = options.createSerpTransport
    ? await options.createSerpTransport()
    : await createSerpTransport({ pacingMs: ctx.env.SERP_PACING_MS });
  return {
    options: { ...options, browserTransport: (url) => transport.fetchHtml(url) },
    close: async () => {
      await transport.close().catch(() => undefined);
    },
  };
}
