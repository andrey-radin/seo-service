import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/**
 * F-T2-16: слишком много блокирующих ресурсов в `<head>`.
 * Это статическая оценка, а не полевая метрика: реальный эффект виден только
 * в PSI/CrUX, которых в контуре нет.
 */
export const perfRenderBlocking: RuleDefinition = {
  id: "perf_render_blocking",
  implVersion: "1.0.0",
  severity: "info",
  impact: 4,
  effort: 5,
  deps: ["helpers/extra-audit"],
  params: { maxBlocking: 3 },
  evaluate(page, ctx) {
    const extra = page.extra;
    if (!extra) return [];
    const limit = ctx.thresholds.maxRenderBlocking ?? perfRenderBlocking.params.maxBlocking ?? 3;
    const total = extra.renderBlockingScripts + extra.stylesheets;
    if (total <= limit) return [];
    return [
      finding(
        perfRenderBlocking,
        page,
        `Блокирующих ресурсов в head: ${total} (синхронных скриптов ${extra.renderBlockingScripts}, стилей ${extra.stylesheets})`,
        {
          total,
          scripts: extra.renderBlockingScripts,
          stylesheets: extra.stylesheets,
          limit,
        },
      ),
    ];
  },
};
