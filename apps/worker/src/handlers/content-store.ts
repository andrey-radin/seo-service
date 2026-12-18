import { eq } from "drizzle-orm";
import {
  getRunJobContext,
  users,
  type Actor,
  type Database,
} from "@seo/db";
import { JobError } from "@seo/shared";

/**
 * Tenant-scoped port for the content lifecycle. The production worker wraps
 * every handler in queue.withWorkspace before calling it; this adapter never
 * guesses a workspace from the process environment.
 */
export interface ContentRunContext {
  db: Database;
  actor: Actor;
  projectId: string;
  manifest: Record<string, unknown>;
}

export interface ContentStore {
  withRun<T>(
    runId: string,
    operation: (context: ContentRunContext) => Promise<T>,
  ): Promise<T>;
}

export function createDbContentStore(db: Database): ContentStore {
  return {
    async withRun(runId, operation) {
      const run = await getRunJobContext(db, runId);
      if (!run) throw new JobError("validation", `run ${runId} not found`);
      if (!run.projectId) throw new JobError("validation", "content run requires projectId");
      const [user] = await db
        .select({ id: users.id, workspaceId: users.workspaceId, role: users.role, blockedAt: users.blockedAt })
        .from(users)
        .where(eq(users.id, run.initiatedBy))
        .limit(1);
      if (!user || user.blockedAt !== null || (user.role !== "user" && user.role !== "admin")) {
        throw new JobError("no_rights", "content run initiator is missing or blocked");
      }
      return operation({
        db,
        actor: { userId: user.id, workspaceId: user.workspaceId, role: user.role },
        projectId: run.projectId,
        manifest: run.manifest,
      });
    },
  };
}
