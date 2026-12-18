import { and, desc, eq } from "drizzle-orm";
import type { Database } from "../client";
import {
  configVersions,
  importMappings,
  notificationPrefs,
  notificationRules,
  projectIntegrations,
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

export interface ProjectRegionInfo {
  wordstatRegion: string | null;
  settingsRegions: string[];
}

/** GAP-04: привязка региона проекта — куки-регион Wordstat + настройки. */
export async function getProjectRegion(
  db: Database,
  projectId: string,
): Promise<ProjectRegionInfo | null> {
  const rows = await db
    .select({
      settings: projects.settings,
      wordstatRegion: projectIntegrations.wordstatRegion,
    })
    .from(projects)
    .leftJoin(projectIntegrations, eq(projectIntegrations.projectId, projects.id))
    .where(eq(projects.id, projectId))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    wordstatRegion: row.wordstatRegion ?? null,
    settingsRegions: row.settings?.region ?? [],
  };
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

/** Включить/выключить правило уведомлений (порог дедупа и severity не меняются). */
export async function setNotificationRuleEnabled(
  db: Database,
  workspaceId: string,
  kind: string,
  enabled: boolean,
): Promise<boolean> {
  const rows = await db
    .update(notificationRules)
    .set({ enabled })
    .where(and(eq(notificationRules.workspaceId, workspaceId), eq(notificationRules.kind, kind)))
    .returning({ kind: notificationRules.kind });
  return rows.length > 0;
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
