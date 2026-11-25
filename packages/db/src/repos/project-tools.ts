import { and, eq } from "drizzle-orm";
import type { Database } from "../client";
import { keywordTargets, projectEvents, urlGroups } from "../schema/index";

/** F-T1-21/22: группы URL и аннотации на таймлайне проекта. */

export async function upsertUrlGroup(
  db: Database,
  input: {
    projectId: string;
    name: string;
    urls: readonly string[];
    keywordIds?: readonly string[];
  },
): Promise<{ id: string; created: boolean }> {
  const existing = await db
    .select({ id: urlGroups.id })
    .from(urlGroups)
    .where(and(eq(urlGroups.projectId, input.projectId), eq(urlGroups.name, input.name)))
    .limit(1);
  let id: string;
  let created = false;
  if (existing[0]) {
    id = existing[0].id;
    await db
      .update(urlGroups)
      .set({ urls: [...input.urls] })
      .where(eq(urlGroups.id, id));
  } else {
    const [row] = await db
      .insert(urlGroups)
      .values({ projectId: input.projectId, name: input.name, urls: [...input.urls] })
      .returning({ id: urlGroups.id });
    if (!row) throw new Error("url group insert returned no row");
    id = row.id;
    created = true;
  }
  for (const keywordId of input.keywordIds ?? []) {
    for (const url of input.urls) {
      await db
        .insert(keywordTargets)
        .values({ keywordId, url, urlGroupId: id })
        .onConflictDoNothing();
    }
  }
  return { id, created };
}

export async function createProjectEvent(
  db: Database,
  input: {
    projectId: string;
    date: string;
    title: string;
    kind: "edit" | "release" | "campaign" | "external" | "todo_done";
    description?: string;
    urlGroupId?: string;
  },
): Promise<string> {
  const [row] = await db
    .insert(projectEvents)
    .values({
      projectId: input.projectId,
      date: input.date,
      title: input.title,
      kind: input.kind,
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.urlGroupId !== undefined ? { urlGroupId: input.urlGroupId } : {}),
    })
    .returning({ id: projectEvents.id });
  if (!row) throw new Error("project event insert returned no row");
  return row.id;
}
