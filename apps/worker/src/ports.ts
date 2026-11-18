import {
  claimJobs,
  enqueueUnit,
  failDependentJobs,
  finalizeUnit,
  getRunBillingContext,
  getRunJobContext,
  heartbeatJob,
  isJobCancelRequested,
  notifyJobDead,
  notifyRunTerminal,
  heartbeatWorker,
  reclaimStaleJobs,
  releaseJobLock,
  type ClaimedJob,
  type Database,
  type EnqueueUnitParams,
  type FinalizeUnitInput,
  type FinalizeUnitResult,
  type ReclaimResult,
  type RunBillingContext,
  type RunJobContext,
} from "@seo/db";
import type { Lane } from "@seo/shared";

/**
 * Порт очереди: worker не знает про SQL. Тесты подменяют порт, продовый
 * адаптер — тонкая обёртка над репозиториями @seo/db.
 */

export interface WorkerQueue {
  claimJobs(input: { lane: Lane; workerId: string; limit: number }): Promise<ClaimedJob[]>;
  heartbeat(jobId: string, workerId: string): Promise<void>;
  reclaim(staleMinutes: number, lane: Lane): Promise<ReclaimResult>;
  finalize(input: FinalizeUnitInput): Promise<FinalizeUnitResult>;
  release(jobId: string, workerId: string): Promise<void>;
  isCancelRequested(jobId: string): Promise<boolean>;
  getRun(runId: string): Promise<RunJobContext | null>;
  getBilling(runId: string): Promise<RunBillingContext | null>;
  enqueueUnit(params: EnqueueUnitParams): Promise<string>;
  failDependents(runId: string, failedJobId: string): Promise<string[]>;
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

export function createDbQueue(db: Database): WorkerQueue {
  return {
    claimJobs: (input) => claimJobs(db, input),
    heartbeat: (jobId, workerId) => heartbeatJob(db, jobId, workerId),
    reclaim: (staleMinutes, lane) => reclaimStaleJobs(db, staleMinutes, lane),
    finalize: (input) => finalizeUnit(db, input),
    release: (jobId, workerId) => releaseJobLock(db, jobId, workerId),
    isCancelRequested: (jobId) => isJobCancelRequested(db, jobId),
    getRun: (runId) => getRunJobContext(db, runId),
    getBilling: (runId) => getRunBillingContext(db, runId),
    enqueueUnit: (params) => enqueueUnit(db, params),
    failDependents: (runId, failedJobId) => failDependentJobs(db, runId, failedJobId),
    notifyJobDead: (input) => notifyJobDead(db, input),
    notifyRunTerminal: (runId) => notifyRunTerminal(db, runId),
    heartbeatWorker: (input) => heartbeatWorker(db, input),
  };
}
