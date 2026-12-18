import { and, eq } from "drizzle-orm";
import {
  decryptSecret,
  encryptSecret,
  type EncryptedPayload,
  type MasterKey,
} from "@seo/shared";
import type { Database } from "../client";
import { credentials, projectIntegrations } from "../schema/index";

/** Провайдеры per-project credentials, срез v1. */
export const PROJECT_CREDENTIAL_PROVIDERS = ["yandex_webmaster", "yandex_metrika"] as const;
export type ProjectCredentialProvider = (typeof PROJECT_CREDENTIAL_PROVIDERS)[number];

export type CredentialStatus = "valid" | "expired" | "revoked" | "unknown";
export type ProjectIntegrationStatus = "ok" | "no_rights" | "broken";

export interface ProviderCredentialPayload {
  token: string;
}

export interface CredentialRowLike {
  id: string;
  workspaceId: string;
  projectId: string | null;
  scope: string;
  provider: string;
  kind: string;
  status: string;
  lastCheckedAt: Date | null;
  createdAt: Date;
  ciphertext?: string;
  iv?: string;
  tag?: string;
  keyVersion?: number;
  meta?: Record<string, unknown>;
}

/** Безопасный вид: без секрета, шифртекста, IV, tag, keyVersion и meta. */
export interface ProjectCredentialView {
  id: string;
  workspaceId: string;
  projectId: string | null;
  scope: string;
  provider: string;
  kind: string;
  status: string;
  configured: true;
  lastCheckedAt: string | null;
  createdAt: string;
}

export function encryptProjectCredential(payload: ProviderCredentialPayload, key: MasterKey): EncryptedPayload {
  return encryptSecret(JSON.stringify(payload), key);
}

export function decryptProjectCredential(payload: EncryptedPayload, keys: ReadonlyMap<number, MasterKey>): ProviderCredentialPayload {
  const parsed: unknown = JSON.parse(decryptSecret(payload, keys));
  if (typeof parsed !== "object" || parsed === null || typeof (parsed as { token?: unknown }).token !== "string") {
    throw new Error("Invalid credential payload");
  }
  return { token: (parsed as { token: string }).token };
}

export function projectCredentialView(row: CredentialRowLike): ProjectCredentialView {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    scope: row.scope,
    provider: row.provider,
    kind: row.kind,
    status: row.status,
    configured: true,
    lastCheckedAt: row.lastCheckedAt ? row.lastCheckedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface SaveProjectCredentialInput {
  workspaceId: string;
  projectId: string;
  provider: ProjectCredentialProvider;
  token: string;
  status?: CredentialStatus;
  webmasterHostId?: string | null;
  metrikaCounterId?: string | null;
  integrationStatus?: ProjectIntegrationStatus;
  lastCheckedAt?: Date | null;
}

/** Создать/обновить per-project OAuth credential + привязку project_integrations. */
export async function saveProjectCredential(db: Database, key: MasterKey, input: SaveProjectCredentialInput): Promise<ProjectCredentialView> {
  const token = input.token.trim();
  if (!token) throw new Error("token is required");
  if (!(PROJECT_CREDENTIAL_PROVIDERS as readonly string[]).includes(input.provider)) {
    throw new Error(`unsupported provider: ${input.provider}`);
  }
  const enc = encryptProjectCredential({ token }, key);
  const status = input.status ?? "unknown";
  const lastCheckedAt = input.lastCheckedAt ?? null;

  const [existing] = await db
    .select({ id: credentials.id })
    .from(credentials)
    .where(and(eq(credentials.workspaceId, input.workspaceId), eq(credentials.projectId, input.projectId), eq(credentials.provider, input.provider)))
    .limit(1);

  let id: string;
  if (existing) {
    id = existing.id;
    await db.update(credentials)
      .set({ ciphertext: enc.ciphertext, iv: enc.iv, tag: enc.tag, keyVersion: enc.keyVersion, kind: "oauth", scope: "project", status, lastCheckedAt })
      .where(and(eq(credentials.workspaceId, input.workspaceId), eq(credentials.id, id)));
  } else {
    const [created] = await db.insert(credentials)
      .values({
        workspaceId: input.workspaceId,
        projectId: input.projectId,
        scope: "project",
        provider: input.provider,
        kind: "oauth",
        ciphertext: enc.ciphertext,
        iv: enc.iv,
        tag: enc.tag,
        keyVersion: enc.keyVersion,
        status,
        lastCheckedAt,
        meta: {},
      })
      .returning({ id: credentials.id });
    id = created?.id ?? "";
  }

  await upsertProjectIntegration(db, {
    workspaceId: input.workspaceId,
    projectId: input.projectId,
    credentialId: id || null,
    webmasterHostId: input.webmasterHostId,
    metrikaCounterId: input.metrikaCounterId,
    status: input.integrationStatus ?? (status === "valid" ? "ok" : "broken"),
  });

  return projectCredentialView({
    id,
    workspaceId: input.workspaceId,
    projectId: input.projectId,
    scope: "project",
    provider: input.provider,
    kind: "oauth",
    status,
    lastCheckedAt,
    createdAt: new Date(),
  });
}

/** Привязка проекта к интеграции; credentialId может быть обновлён отдельно. */
export async function upsertProjectIntegration(db: Database, input: {
  workspaceId: string;
  projectId: string;
  credentialId?: string | null;
  webmasterHostId?: string | null;
  metrikaCounterId?: string | null;
  status?: ProjectIntegrationStatus;
  lastSyncAt?: Date | null;
}): Promise<void> {
  const [existing] = await db.select({ id: projectIntegrations.id }).from(projectIntegrations).where(eq(projectIntegrations.projectId, input.projectId)).limit(1);
  const patch = {
    ...(input.credentialId !== undefined ? { credentialId: input.credentialId } : {}),
    ...(input.webmasterHostId !== undefined ? { webmasterHostId: input.webmasterHostId } : {}),
    ...(input.metrikaCounterId !== undefined ? { metrikaCounterId: input.metrikaCounterId } : {}),
    ...(input.status ? { status: input.status } : {}),
    ...(input.lastSyncAt !== undefined ? { lastSyncAt: input.lastSyncAt } : {}),
  };
  if (existing) {
    await db.update(projectIntegrations).set(patch).where(eq(projectIntegrations.id, existing.id));
  } else {
    await db.insert(projectIntegrations).values({
      projectId: input.projectId,
      credentialId: input.credentialId ?? null,
      webmasterHostId: input.webmasterHostId ?? null,
      metrikaCounterId: input.metrikaCounterId ?? null,
      status: input.status ?? "ok",
      lastSyncAt: input.lastSyncAt ?? null,
    });
  }
}

export interface ProjectIntegrationBinding {
  credentialId: string | null;
  webmasterHostId: string | null;
  metrikaCounterId: string | null;
  wordstatRegion: string | null;
  gscProperty: string | null;
  searchApiEnabled: boolean;
  status: string;
  lastSyncAt: Date | null;
}

/** project_integrations не содержит workspace_id; доступ проверяет вызывающий. */
export async function getProjectIntegration(db: Database, _workspaceId: string, projectId: string): Promise<ProjectIntegrationBinding | null> {
  const [binding] = await db
    .select({
      credentialId: projectIntegrations.credentialId,
      webmasterHostId: projectIntegrations.webmasterHostId,
      metrikaCounterId: projectIntegrations.metrikaCounterId,
      wordstatRegion: projectIntegrations.wordstatRegion,
      gscProperty: projectIntegrations.gscProperty,
      searchApiEnabled: projectIntegrations.searchApiEnabled,
      status: projectIntegrations.status,
      lastSyncAt: projectIntegrations.lastSyncAt,
    })
    .from(projectIntegrations)
    .where(eq(projectIntegrations.projectId, projectId))
    .limit(1);
  return binding ?? null;
}

/** Расшифрованный per-project токен; вызывать только внутри withWorkspace. */
export async function getProjectCredentialSecret(db: Database, key: MasterKey, workspaceId: string, projectId: string, provider: ProjectCredentialProvider): Promise<ProviderCredentialPayload | null> {
  const [row] = await db
    .select({ ciphertext: credentials.ciphertext, iv: credentials.iv, tag: credentials.tag, keyVersion: credentials.keyVersion })
    .from(credentials)
    .where(and(
      eq(credentials.workspaceId, workspaceId),
      eq(credentials.projectId, projectId),
      eq(credentials.provider, provider),
      eq(credentials.status, "valid"),
    ))
    .limit(1);
  if (!row) return null;
  return decryptProjectCredential({ ciphertext: row.ciphertext, iv: row.iv, tag: row.tag, keyVersion: row.keyVersion }, new Map([[key.version, key]]));
}

/** Список безопасных view per-project. */
export async function listProjectCredentials(db: Database, workspaceId: string, projectId: string): Promise<ProjectCredentialView[]> {
  const rows = await db.select().from(credentials)
    .where(and(eq(credentials.workspaceId, workspaceId), eq(credentials.projectId, projectId)))
    .orderBy(credentials.provider, credentials.createdAt);
  return rows.filter((r) => r.status !== "revoked").map((r) => projectCredentialView(r));
}

export async function revokeProjectCredential(db: Database, workspaceId: string, projectId: string, provider: ProjectCredentialProvider): Promise<void> {
  await db.update(credentials).set({ status: "revoked" })
    .where(and(eq(credentials.workspaceId, workspaceId), eq(credentials.projectId, projectId), eq(credentials.provider, provider)));
  await db.update(projectIntegrations).set({ credentialId: null, status: "no_rights" }).where(eq(projectIntegrations.projectId, projectId));
}

export async function markCredentialChecked(db: Database, workspaceId: string, id: string, status: CredentialStatus): Promise<void> {
  await db.update(credentials).set({ status, lastCheckedAt: new Date() }).where(and(eq(credentials.workspaceId, workspaceId), eq(credentials.id, id)));
}
