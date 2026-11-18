import { createNotImplementedHandler } from "./default";
import { createPipelineHandler } from "./pipeline";
import { HandlerRegistry, type JobHandler } from "./types";

/** Набор обработчиков F1: orchestrator пайплайнов + честная заглушка. */
export function buildRegistry(extra: readonly JobHandler[] = []): HandlerRegistry {
  return new HandlerRegistry(
    [...extra, createPipelineHandler()],
    createNotImplementedHandler(),
  );
}

export * from "./types";
export { createPipelineHandler } from "./pipeline";
export { createNotImplementedHandler } from "./default";
