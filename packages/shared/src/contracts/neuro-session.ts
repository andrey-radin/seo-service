import type { Engine } from "./common";

/**
 * Резолв нейро-сессии при постановке джобы (ТЗ §13.2, §28.48, §28.58).
 *
 * 1) (purpose='neuro', engine, project_id) — если есть, используем (независимо от status);
 * 2) иначе (purpose='neuro', engine, project_id IS NULL) — workspace-сессия;
 * 3) иначе — session_missing (честный отказ, deep-link в Admin UI).
 *
 * Fallback с project-scoped на workspace ЗАПРЕЩЁН.
 */

export interface NeuroSessionCandidate {
  id: string;
  purpose: "wordstat" | "serp" | "neuro" | "render";
  engine: Engine | null;
  projectId: string | null;
  status: "active" | "expired" | "captcha" | "login_required" | "unknown";
}

export interface ResolveNeuroSessionInput {
  projectId: string | null;
  engine: Engine;
  sessions: readonly NeuroSessionCandidate[];
}

export type NeuroSessionResolution =
  | { status: "resolved"; sessionId: string; scope: "project" | "workspace"; sessionStatus: NeuroSessionCandidate["status"] }
  | { status: "missing"; errorClass: "session_missing" };

export function resolveNeuroSession(input: ResolveNeuroSessionInput): NeuroSessionResolution {
  const candidates = input.sessions.filter(
    (session) => session.purpose === "neuro" && session.engine === input.engine,
  );

  if (input.projectId) {
    const projectScoped = candidates.find((session) => session.projectId === input.projectId);
    if (projectScoped) {
      return {
        status: "resolved",
        sessionId: projectScoped.id,
        scope: "project",
        sessionStatus: projectScoped.status,
      };
    }
  }

  const workspaceScoped = candidates.find((session) => session.projectId === null);
  if (workspaceScoped) {
    return {
      status: "resolved",
      sessionId: workspaceScoped.id,
      scope: "workspace",
      sessionStatus: workspaceScoped.status,
    };
  }

  return { status: "missing", errorClass: "session_missing" };
}

/** Нейро-промпты в workspace-сессии требуют acceptance (§28.36). */
export function requiresNeuroSharedAccountAcceptance(scope: "project" | "workspace"): boolean {
  return scope === "workspace";
}
