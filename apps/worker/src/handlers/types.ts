import type { ClaimedJob } from "@seo/db";
import type { Env, JobKind } from "@seo/shared";
import type { Logger } from "../logger";
import type { WorkerQueue } from "../ports";

/** Контракт обработчика джобы: один handler — один/несколько kind-ов (§6). */

export interface HandlerResult {
  /** Полнота [0..1] для spend_policy; по умолчанию 1 для done. */
  completeness?: number;
  browserSeconds?: number;
  captchaTimeoutSeconds?: number;
  /**
   * Не списывать/возвращать кредиты orchestrator-ом: резерв покрывает
   * unit-джобы шагов, каждая из которых финализируется сама.
   */
  deferSettlement?: boolean;
}

export interface JobContext {
  job: ClaimedJob;
  /** Кооперативная отмена: graceful shutdown или cancel_requested. */
  signal: AbortSignal;
  log: Logger;
  queue: WorkerQueue;
  env: Env;
}

export interface JobHandler {
  readonly id: string;
  readonly kinds: readonly JobKind[];
  handle(ctx: JobContext): Promise<HandlerResult | void>;
}

/**
 * §9.3: выбор модели для задачи.
 *
 * Обработчик не знает про каталог и политику — он спрашивает резолвер, а
 * резолвер (в `main.ts`) читает `llm_settings`, факты каталога и политику
 * workspace. `null` означает «ни одна модель не проходит политику»: шаг должен
 * честно стать недоступным, а не взять модель из окружения в обход запрета.
 *
 * `runId` нужен, чтобы найти workspace: настройки задаются на workspace, а не
 * на процесс воркера.
 */
export type ModelResolver = (taskKind: string, runId: string) => Promise<string | null>;

export class HandlerRegistry {
  private readonly byKind = new Map<JobKind, JobHandler>();
  private readonly fallback: JobHandler;

  constructor(handlers: readonly JobHandler[], fallback: JobHandler) {
    this.fallback = fallback;
    for (const handler of handlers) {
      for (const kind of handler.kinds) {
        if (this.byKind.has(kind)) {
          throw new Error(`Duplicate handler for kind=${kind}`);
        }
        this.byKind.set(kind, handler);
      }
    }
  }

  resolve(kind: JobKind): JobHandler {
    return this.byKind.get(kind) ?? this.fallback;
  }

  get implementedKinds(): JobKind[] {
    return [...this.byKind.keys()].sort();
  }
}
