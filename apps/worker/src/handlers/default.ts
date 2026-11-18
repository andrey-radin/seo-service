import { JobError } from "@seo/shared";
import type { JobHandler } from "./types";

/**
 * Заглушка для kind-ов, чьи обработчики появятся в F2–F4. Честный терминальный
 * отказ (error_class=unknown, spend_policy=conservative → списание 0): лучше
 * упасть явно, чем имитировать результат (§28).
 */
export function createNotImplementedHandler(): JobHandler {
  return {
    id: "not_implemented",
    kinds: [],
    async handle(ctx) {
      throw new JobError(
        "unknown",
        `handler_not_implemented: kind=${ctx.job.kind} (phase F2+), job=${ctx.job.id}`,
      );
    },
  };
}
