import { listContentVersionContents } from "@seo/db";
import { contentVersionTitle } from "./content-dto";

interface TitleSource {
  id: string;
  draftVersionId: string | null;
  liveVersionId: string | null;
}

export interface ContentVersionInfo {
  title: string | null;
  /** Балл GEO-цитируемости 0–100 из metadata.fact_checked-версии, если считался. */
  geoScore: number | null;
}

type Db = Parameters<typeof listContentVersionContents>[0];

function geoScoreFromMetadata(metadata: Record<string, unknown> | undefined): number | null {
  const citability = metadata?.geoCitability;
  if (citability === null || typeof citability !== "object" || Array.isArray(citability)) return null;
  const score = (citability as Record<string, unknown>).score;
  return typeof score === "number" && Number.isFinite(score) ? Math.round(score) : null;
}

/** Заголовок статьи и оценка цитируемости для списка: из draft/live-версии. */
export async function contentVersionInfoByItem(
  db: Db,
  items: TitleSource[],
): Promise<Map<string, ContentVersionInfo>> {
  const versionByItem = new Map<string, string>();
  const versionIds: string[] = [];
  for (const item of items) {
    const versionId = item.draftVersionId ?? item.liveVersionId;
    if (versionId) {
      versionByItem.set(item.id, versionId);
      versionIds.push(versionId);
    }
  }
  const info = new Map<string, ContentVersionInfo>();
  if (versionIds.length === 0) return info;
  const versions = await listContentVersionContents(db, versionIds);
  const byId = new Map(versions.map((version) => [version.id, version]));
  for (const [itemId, versionId] of versionByItem) {
    const version = byId.get(versionId);
    info.set(itemId, {
      title: contentVersionTitle(version?.content),
      geoScore: geoScoreFromMetadata(version?.metadata),
    });
  }
  return info;
}
