import { z } from "zod";

export const CONTENT_STATES = [
  "planned",
  "reserved",
  "briefed",
  "drafting",
  "draft",
  "fact_check",
  "review",
  "approved",
  "publishing",
  "published",
  "blocked",
  "rejected",
  "failed",
  "archived",
  "rolled_back",
] as const;

export const contentStateSchema = z.enum(CONTENT_STATES);
export type ContentState = z.infer<typeof contentStateSchema>;

/** Канонический список обязательных quality gates для утверждения контента. */
export const REQUIRED_BLOCKING_GATE_IDS = [
  "ownership",
  "url_uniqueness",
  "body_hygiene",
  "facts_evidence",
  "sources_links",
  "duplicates",
] as const;

export const CONTENT_VERSION_STAGES = ["plan", "brief", "draft", "fact_checked"] as const;
export const contentVersionStageSchema = z.enum(CONTENT_VERSION_STAGES);
export type ContentVersionStage = z.infer<typeof contentVersionStageSchema>;

/** Единственная state machine для API, worker и persistence. */
export const CONTENT_TRANSITIONS: Readonly<Record<ContentState, readonly ContentState[]>> = {
  planned: ["reserved", "blocked", "archived", "failed"],
  reserved: ["briefed", "drafting", "blocked", "failed", "archived"],
  briefed: ["drafting", "blocked", "failed"],
  drafting: ["draft", "failed"],
  draft: ["fact_check", "blocked", "failed"],
  fact_check: ["review", "blocked", "failed"],
  review: ["approved", "rejected", "blocked"],
  approved: ["publishing", "blocked", "failed"],
  publishing: ["published", "approved", "failed"],
  published: ["reserved", "publishing", "rolled_back", "archived", "failed"],
  blocked: ["reserved", "briefed", "drafting", "draft", "fact_check", "review", "failed", "archived"],
  rejected: ["reserved", "drafting", "archived"],
  failed: ["reserved", "briefed", "drafting", "draft", "fact_check", "review", "archived"],
  archived: ["planned"],
  rolled_back: ["reserved", "archived", "failed"],
};

export class ContentTransitionError extends Error {
  constructor(readonly from: ContentState, readonly to: ContentState) {
    super(`Недопустимый переход контента: ${from} → ${to}`);
    this.name = "ContentTransitionError";
  }
}

export function canTransitionContent(from: ContentState, to: ContentState): boolean {
  return CONTENT_TRANSITIONS[from].includes(to);
}

export function assertContentTransition(from: ContentState, to: ContentState): void {
  if (!canTransitionContent(from, to)) throw new ContentTransitionError(from, to);
}
