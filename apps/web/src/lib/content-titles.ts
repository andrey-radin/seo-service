import { listContentVersionContents } from "@seo/db";
import { contentVersionTitle } from "./content-dto";

interface TitleSource {
  id: string;
  draftVersionId: string | null;
  liveVersionId: string | null;
}

type Db = Parameters<typeof listContentVersionContents>[0];

/** Заголовок статьи для списка: тема плана или title черновика/live-версии. */
export async function contentTitlesByItem(
  db: Db,
  items: TitleSource[],
): Promise<Map<string, string | null>> {
  const versionByItem = new Map<string, string>();
  const versionIds: string[] = [];
  for (const item of items) {
    const versionId = item.draftVersionId ?? item.liveVersionId;
    if (versionId) {
      versionByItem.set(item.id, versionId);
      versionIds.push(versionId);
    }
  }
  const titles = new Map<string, string | null>();
  if (versionIds.length === 0) return titles;
  const versions = await listContentVersionContents(db, versionIds);
  const contentById = new Map(versions.map((version) => [version.id, version.content]));
  for (const [itemId, versionId] of versionByItem) {
    titles.set(itemId, contentVersionTitle(contentById.get(versionId)));
  }
  return titles;
}
