import { z } from "zod";

export type ActionStatus = "open" | "in_progress" | "done" | "ignored";

export interface ActionRow {
  id: string;
  projectId: string;
  taskKey: string;
  sourceKind: string;
  sourceRef: string | null;
  ruleId: string | null;
  scope: string;
  scopeRef: string | null;
  titleRu: string;
  impact: number;
  effort: number;
  priority: number;
  affected: string[];
  status: string;
  assigneeId: string | null;
  dueDate: string | null;
  firstSeenRun: string | null;
  lastSeenRun: string | null;
  resolvedRun: string | null;
  ignoreReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ActionView {
  id: string;
  title: string;
  ruleId: string | null;
  scope: string;
  priority: number;
  affected: string[];
  status: string;
  assigneeId: string | null;
  dueDate: string | null;
  sourceKind: string;
  firstSeenRun: string | null;
  lastSeenRun: string | null;
  updatedAt: string;
}

export function actionView(row: ActionRow): ActionView {
  return {
    id: row.id,
    title: row.titleRu,
    ruleId: row.ruleId,
    scope: row.scope,
    priority: row.priority,
    affected: row.affected,
    status: row.status,
    assigneeId: row.assigneeId,
    dueDate: row.dueDate,
    sourceKind: row.sourceKind,
    firstSeenRun: row.firstSeenRun,
    lastSeenRun: row.lastSeenRun,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export const actionPatchSchema = z.object({
  status: z.enum(["open", "in_progress", "done", "ignored"]).optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  dueDate: z.iso.date().nullable().optional(),
  ignoreReason: z.string().trim().max(500).nullable().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, {
  message: "Нужно передать хотя бы одно поле",
}).refine((value) => value.status !== "ignored" || Boolean(value.ignoreReason?.trim()), {
  message: "Для игнорирования нужна причина",
  path: ["ignoreReason"],
});
