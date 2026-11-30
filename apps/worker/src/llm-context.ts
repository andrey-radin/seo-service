import { AsyncLocalStorage } from "node:async_hooks";

export interface LlmExecutionContext {
  workspaceId: string;
  runId: string;
}

const llmContext = new AsyncLocalStorage<LlmExecutionContext>();

/** Scope only the handler; queue finalization must not inherit job context. */
export function runWithLlmContext<T>(context: LlmExecutionContext, operation: () => T): T {
  return llmContext.run(context, operation);
}

export function currentLlmContext(): LlmExecutionContext | null {
  return llmContext.getStore() ?? null;
}
