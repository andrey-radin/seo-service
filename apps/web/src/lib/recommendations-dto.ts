export interface RecommendationRow {
  id: string;
  workspaceId: string;
  projectId: string;
  itemId: string | null;
  type: string;
  priority: number;
  title: string;
  rationale: string;
  status: string;
  expiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  evidenceRefs: string[];
  data: Record<string, unknown>;
}

export interface RecommendationView {
  id: string;
  itemId: string | null;
  type: string;
  priority: number;
  title: string;
  rationale: string;
  status: string;
  expiresAt: string | null;
  createdAt: string;
}

export function recommendationView(row: RecommendationRow): RecommendationView {
  return {
    id: row.id,
    itemId: row.itemId,
    type: row.type,
    priority: row.priority,
    title: row.title,
    rationale: row.rationale,
    status: row.status,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}
