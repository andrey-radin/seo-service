import { projects, runs, type Database } from "@seo/db";
import { and, asc, desc, eq, gte, inArray, lt, or, sql, type SQLWrapper } from "drizzle-orm";
import { z } from "zod";
import { RUN_KIND_LABELS, matchingRunTools } from "./tool-titles";
import { HISTORY_STATUSES } from "./run-status";

const PAGE_SIZE = 50;

const filtersSchema = z.object({
  q: z.string().trim().max(200).catch(""),
  status: z.enum(HISTORY_STATUSES).or(z.literal("")).catch(""),
  project: z.guid().catch(""),
  from: z.iso.date().catch(""),
  to: z.iso.date().catch(""),
  page: z.string().regex(/^[1-9]\d{0,7}$/).transform(Number).catch(1),
});

export type RunFilters = z.output<typeof filtersSchema>;

export function parseRunFilters(input: Record<string, string | string[] | undefined>) {
  return filtersSchema.parse(input);
}

function searchRuns(query: string) {
  const needle = query.toLowerCase();
  const pattern = `%${needle.replace(/[!%_]/g, "!$&")}%`;
  const contains = (field: SQLWrapper) => sql`lower(${field}) like ${pattern} escape '!'`;
  const kinds = Object.keys(RUN_KIND_LABELS).filter((kind) => RUN_KIND_LABELS[kind]!.toLowerCase().includes(needle));
  return or(contains(sql`cast(${runs.id} as text)`), contains(projects.name), contains(projects.domain),
    contains(runs.toolId), inArray(runs.toolId, matchingRunTools(needle)), inArray(runs.kind, kinds));
}

export async function readRunHistory(db: Database, userId: string, filters: RunFilters) {
  const { q, status, project, from, to, page } = filters;
  const own = eq(runs.initiatedBy, userId);
  const midnight = (date: string) => new Date(`${date}T00:00:00+03:00`);
  const rows = await db.select({
    id: runs.id, toolId: runs.toolId, kind: runs.kind, status: runs.status,
    createdAt: runs.createdAt, finishedAt: runs.finishedAt,
    creditsReserved: runs.creditsReserved, creditsUsed: runs.creditsUsed,
    degradations: runs.degradations, projectName: projects.name,
  }).from(runs).leftJoin(projects, eq(runs.projectId, projects.id))
    .where(and(own,
      q ? searchRuns(q) : undefined,
      status ? eq(runs.status, status) : undefined,
      project ? eq(runs.projectId, project) : undefined,
      from ? gte(runs.createdAt, midnight(from)) : undefined,
      to ? lt(runs.createdAt, new Date(midnight(to).getTime() + 86_400_000)) : undefined,
    ))
    .orderBy(desc(runs.createdAt), desc(runs.id))
    .limit(PAGE_SIZE + 1).offset((page - 1) * PAGE_SIZE);
  const choices = await db.selectDistinct({ id: projects.id, name: projects.name, domain: projects.domain })
    .from(projects).innerJoin(runs, eq(runs.projectId, projects.id)).where(own)
    .orderBy(asc(projects.name), asc(projects.domain));
  return { rows: rows.slice(0, PAGE_SIZE), hasNext: rows.length > PAGE_SIZE, projects: choices };
}
