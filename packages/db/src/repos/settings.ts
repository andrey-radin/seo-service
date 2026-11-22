import { and, desc, eq, sql } from "drizzle-orm";
import type { Database } from "../client";
import {
  acceptances,
  configVersions,
  importMappings,
  notificationPrefs,
  notificationRules,
  projects,
  regions,
  users,
} from "../schema/index";

/**
 * Чтение «настроек» для Admin UI (§25, панель «Настройки»).
 *
 * Это честный статус без выдумок: отдельные таблицы есть только под
 * регионы, TopVisor-маппинги, scoring/rules-версии и уведомления. SERP/
 * нейро/краулер/бренд-настройки живут в `projects.settings` JSONB и
 * env-константах — их показываем как есть (что задано — показываем, чего
 * нет — пишем «не задано»). Секретов здесь нет.
 */

export interface SettingsProjectView {
  id: string;
  name: string;
  domain: string;
  /** Настройки проекта как лежат в JSONB (§). */
  settings: {
    region: string[];
    deviceDefault: string;
    renderJs: boolean;
    robotsPolicy: string;
    authCrawlRef: string;
    evidenceRetentionDays: number;
    neuroEnabled: boolean;
    serpMethodDefault: Record<string, "cloud" | "browser" | "auto">;
  };
}

/** Проекты workspace с их настройками (для админа — все проекты workspace). */
export async function listProjectSettings(
  db: Database,
  workspaceId: string,
): Promise<SettingsProjectView[]> {
  const rows = await db
    .select()
    .from(projects)
    .where(eq(projects.workspaceId, workspaceId))
    .orderBy(projects.name);
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    domain: row.domain,
    settings: {
      region: row.settings.region ?? [],
      deviceDefault: row.settings.deviceDefault ?? "desktop",
      renderJs: row.settings.renderJs ?? false,
      robotsPolicy: row.settings.robotsPolicy ?? "respect",
      authCrawlRef: row.settings.authCrawlRef ?? "",
      evidenceRetentionDays: row.settings.evidenceRetentionDays ?? 0,
      neuroEnabled: row.settings.neuroEnabled ?? false,
      serpMethodDefault: row.settings.serpMethodDefault ?? {},
    },
  }));
}

/** Каталог регионов (engine/code/name), где есть записи. */
export async function listRegions(db: Database) {
  return db.select().from(regions).orderBy(regions.engine, regions.code);
}

export interface ImportMappingView {
  id: string;
  name: string;
  kind: string;
  projectName: string | null;
  mappingKeys: number;
  updatedAt: Date;
}

/** TopVisor-импорт-маппинги workspace (join проектов). */
export async function listImportMappings(
  db: Database,
  workspaceId: string,
): Promise<ImportMappingView[]> {
  const rows = await db
    .select({
      id: importMappings.id,
      name: importMappings.name,
      kind: importMappings.kind,
      projectName: projects.name,
      mapping: importMappings.mapping,
      updatedAt: importMappings.updatedAt,
    })
    .from(importMappings)
    .leftJoin(projects, eq(importMappings.projectId, projects.id))
    .where(eq(projects.workspaceId, workspaceId))
    .orderBy(importMappings.kind, importMappings.name);
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    kind: row.kind,
    projectName: row.projectName ?? null,
    mappingKeys: Object.keys(row.mapping ?? {}).length,
    updatedAt: row.updatedAt,
  }));
}

export interface ConfigVersionView {
  kind: string;
  version: string;
  notes: string | null;
  activeFrom: Date;
  activeTo: Date | null;
  contentHash: string;
}

/** Версии конфигов (scoring/ruleset/…) — свежие по kind. */
export async function listConfigVersions(
  db: Database,
): Promise<ConfigVersionView[]> {
  const rows = await db
    .select()
    .from(configVersions)
    .orderBy(desc(configVersions.createdAt))
    .limit(200);
  return rows.map((row) => ({
    kind: row.kind,
    version: row.version,
    notes: row.notes ?? null,
    activeFrom: row.activeFrom,
    activeTo: row.activeTo ?? null,
    contentHash: row.contentHash,
  }));
}

/** Правила уведомлений workspace (§24): по kind. */
export async function listNotificationRules(db: Database, workspaceId: string) {
  return db
    .select()
    .from(notificationRules)
    .where(eq(notificationRules.workspaceId, workspaceId))
    .orderBy(notificationRules.kind);
}

export interface NotificationPrefView {
  userId: string;
  userName: string;
  userEmail: string;
  projectName: string | null;
  events: Record<string, boolean>;
}

/** Настройки уведомлений пользователей workspace. */
export async function listNotificationPrefs(
  db: Database,
  workspaceId: string,
): Promise<NotificationPrefView[]> {
  const rows = await db
    .select({
      userId: notificationPrefs.userId,
      userName: users.name,
      userEmail: users.email,
      projectName: projects.name,
      events: notificationPrefs.events,
    })
    .from(notificationPrefs)
    .innerJoin(users, eq(notificationPrefs.userId, users.id))
    .leftJoin(projects, eq(notificationPrefs.projectId, projects.id))
    .where(eq(users.workspaceId, workspaceId))
    .orderBy(users.name);
  return rows.map((row) => ({
    userId: row.userId,
    userName: row.userName,
    userEmail: row.userEmail,
    projectName: row.projectName ?? null,
    events: row.events ?? {},
  }));
}

export interface AcceptanceView {
  userName: string;
  userEmail: string;
  kinds: string[];
}

/** Исходная строка из join'а acceptances × users. */
export interface AcceptanceRow {
  userName: string;
  userEmail: string;
  kind: string;
}

/** Пользователи с принятыми согласиями (по userEmail). Чистая функция — для теста. */
export function groupAcceptancesByUser(rows: readonly AcceptanceRow[]): AcceptanceView[] {
  const byUser = new Map<string, AcceptanceView>();
  for (const row of rows) {
    const item = byUser.get(row.userEmail) ?? {
      userName: row.userName,
      userEmail: row.userEmail,
      kinds: [],
    };
    item.kinds.push(row.kind);
    byUser.set(row.userEmail, item);
  }
  return [...byUser.values()];
}

/** Согласия §25 пользователей workspace (что приняли). */
export async function listAcceptancesPerUser(
  db: Database,
  workspaceId: string,
): Promise<AcceptanceView[]> {
  const rows = await db
    .select({
      userName: users.name,
      userEmail: users.email,
      kind: acceptances.kind,
    })
    .from(acceptances)
    .innerJoin(users, eq(acceptances.userId, users.id))
    .where(eq(users.workspaceId, workspaceId))
    .orderBy(users.name, acceptances.kind);
  return groupAcceptancesByUser(rows as AcceptanceRow[]);
}

/** Сколько согласий принято по каждому виду (аггрегат для сводки). */
export async function acceptanceCounts(db: Database) {
  const rows = await db
    .select({ kind: acceptances.kind, count: sql<number>`count(*)::int` })
    .from(acceptances)
    .groupBy(acceptances.kind);
  return Object.fromEntries(rows.map((row) => [row.kind, row.count]));
}

/** Число пользователей workspace — для блока согласий (сколько всего). */
export async function countWorkspaceUsers(db: Database, workspaceId: string): Promise<number> {
  const rows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(users)
    .where(and(eq(users.workspaceId, workspaceId)));
  return rows[0]?.count ?? 0;
}
