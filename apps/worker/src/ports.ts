import {
  claimJobs,
  enqueueUnit,
  finalizeUnit,
  getRunBillingContext,
  getRunJobContext,
  getRunWorkspaceIdForBroker,
  heartbeatJob,
  isJobCancelRequested,
  notifyJobDead,
  notifyRunTerminal,
  heartbeatWorker,
  reclaimStaleJobs,
  releaseJobLock,
  enqueuePipelinePlan,
  type ClaimedJob,
  type DbHandle,
  type EnqueueUnitParams,
  type FinalizeUnitInput,
  type FinalizeUnitResult,
  type ReclaimResult,
  type RunBillingContext,
  type RunJobContext,
} from "@seo/db";
import type { FrozenPipelinePlan, Lane } from "@seo/shared";

/**
 * Порт очереди: worker не знает про SQL. Тесты подменяют порт, продовый
 * адаптер — тонкая обёртка над репозиториями @seo/db.
 */

export interface WorkerQueue {
  /** Broker lookup before the tenant context is known. */
  getWorkspaceId(runId: string): Promise<string | null>;
  /** Execute all domain queries for a job under its tenant GUC. */
  withWorkspace<T>(workspaceId: string, operation: () => Promise<T>): Promise<T>;
  claimJobs(input: { lane: Lane; workerId: string; limit: number }): Promise<ClaimedJob[]>;
  heartbeat(jobId: string, workerId: string, attempts: number): Promise<void>;
  reclaim(staleMinutes: number, lane: Lane): Promise<ReclaimResult>;
  finalize(input: FinalizeUnitInput): Promise<FinalizeUnitResult>;
  release(jobId: string, workerId: string, attempts: number): Promise<void>;
  isCancelRequested(jobId: string): Promise<boolean>;
  getRun(runId: string): Promise<RunJobContext | null>;
  getBilling(runId: string): Promise<RunBillingContext | null>;
  enqueueUnit(params: EnqueueUnitParams): Promise<string>;
  /** Insert the immutable pipeline plan atomically; billing stays server-owned. */
  enqueuePlan(input: { runId: string; plan: FrozenPipelinePlan }): Promise<Array<{ unitIndex: number; jobId: string }>>;
  /** DLQ-уведомление (§6): после max_attempts джоба становится dead. */
  notifyJobDead(input: {
    jobId: string;
    runId: string;
    errorClass: string | null;
  }): Promise<void>;
  /** Одно уведомление на терминальный run. */
  notifyRunTerminal(runId: string): Promise<void>;
  /** Heartbeat процесса (не джобы): /readyz и worker_down. */
  heartbeatWorker(input: { workerId: string; lane: Lane; version: string }): Promise<void>;
}

export function createDbQueue(handle: DbHandle): WorkerQueue {
  const system = <T>(operation: () => Promise<T>): Promise<T> => handle.withSystem(operation);
  return {
    getWorkspaceId: (runId) => system(() => getRunWorkspaceIdForBroker(handle.db, runId)),
    withWorkspace: (workspaceId, operation) => handle.withWorkspace(workspaceId, operation),
    // Queue locks and worker heartbeats are global broker state, not tenant data.
    claimJobs: (input) => system(() => claimJobs(handle.db, input)),
    heartbeat: (jobId, workerId, attempts) => system(() => heartbeatJob(handle.db, jobId, workerId, attempts)),
    reclaim: (staleMinutes, lane) => system(() => reclaimStaleJobs(handle.db, staleMinutes, lane)),
    release: (jobId, workerId, attempts) => system(() => releaseJobLock(handle.db, jobId, workerId, attempts)),
    isCancelRequested: (jobId) => system(() => isJobCancelRequested(handle.db, jobId)),
    heartbeatWorker: (input) => system(() => heartbeatWorker(handle.db, input)),
    // Everything below reads or writes tenant-owned rows and is called by the
    // worker inside withWorkspace (reclaim follow-up resolves the run first).
    finalize: (input) => finalizeUnit(handle.db, input),
    getRun: (runId) => getRunJobContext(handle.db, runId),
    getBilling: (runId) => getRunBillingContext(handle.db, runId),
    enqueueUnit: (params) => enqueueUnit(handle.db, params),
    enqueuePlan: (input) => enqueuePipelinePlan(handle.db, input),
    notifyJobDead: (input) => notifyJobDead(handle.db, input),
    notifyRunTerminal: (runId) => notifyRunTerminal(handle.db, runId),
  };
}
