import { getTableName } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { credentials, projects, users } from "./schema/auth";
import {
  contentAssets,
  contentFacts,
  contentGateResults,
  contentItems,
  contentKeywordClaims,
  contentRefreshEvents,
  contentReviews,
  contentSchedules,
  contentSources,
  contentVersions,
  publicationAttempts,
  publications,
  publicationTargets,
  scheduleOccurrences,
  strategyRecommendations,
} from "./schema/content";
import { providerBudgets, providerUsageLedger } from "./schema/ops";

function foreignKeys(table: PgTable) {
  return getTableConfig(table).foreignKeys.map((foreignKey) => {
    const reference = foreignKey.reference();
    return {
      name: foreignKey.getName(),
      columns: reference.columns.map((column) => column.name),
      notNull: reference.columns.map((column) => column.notNull),
      foreignTable: getTableName(reference.foreignColumns[0]!.table),
      foreignColumns: reference.foreignColumns.map((column) => column.name),
      onDelete: foreignKey.onDelete,
    };
  });
}

function tableIndex(table: PgTable, name: string, unique: boolean): string[] {
  const index = getTableConfig(table).indexes.find((candidate) => candidate.config.name === name);
  expect(index?.config.unique, `${name} must have the expected uniqueness`).toBe(unique);
  return index!.config.columns.map((column) => {
    if (!("name" in column) || typeof column.name !== "string") {
      throw new Error(`${name} must use named columns`);
    }
    return column.name;
  });
}

function uniqueIndex(table: PgTable, name: string): string[] {
  return tableIndex(table, name, true);
}

/** Nullable FK columns explicitly declared in SQL 0109–0111; all others are NOT NULL. */
const nullableForeignKeyColumns = new Set([
  "content_items_draft_version_item_fk:draft_version_id",
  "content_items_live_version_item_fk:live_version_id",
  "content_versions_creator_tenant_fk:created_by",
  "content_versions_parent_item_fk:parent_version_id",
  "content_assets_version_item_fk:version_id",
  "content_schedules_item_tenant_fk:item_id",
  "strategy_recommendations_item_tenant_fk:item_id",
  "content_refresh_events_from_version_item_fk:from_version_id",
  "content_refresh_events_to_version_item_fk:to_version_id",
]);

const tenantRelationships = [
  [contentItems, "content_items_project_tenant_fk", ["workspace_id", "project_id"], "projects", ["workspace_id", "id"], "restrict"],
  [contentItems, "content_items_owner_tenant_fk", ["workspace_id", "owner_id"], "users", ["workspace_id", "id"], "restrict"],
  [contentItems, "content_items_draft_version_item_fk", ["workspace_id", "id", "draft_version_id"], "content_versions", ["workspace_id", "item_id", "id"], "restrict"],
  [contentItems, "content_items_live_version_item_fk", ["workspace_id", "id", "live_version_id"], "content_versions", ["workspace_id", "item_id", "id"], "restrict"],
  [contentVersions, "content_versions_item_tenant_fk", ["workspace_id", "item_id"], "content_items", ["workspace_id", "id"], "restrict"],
  [contentVersions, "content_versions_creator_tenant_fk", ["workspace_id", "created_by"], "users", ["workspace_id", "id"], "restrict"],
  [contentVersions, "content_versions_parent_item_fk", ["workspace_id", "item_id", "parent_version_id"], "content_versions", ["workspace_id", "item_id", "id"], "restrict"],
  [contentSources, "content_sources_item_tenant_fk", ["workspace_id", "item_id"], "content_items", ["workspace_id", "id"], "restrict"],
  [contentFacts, "content_facts_item_tenant_fk", ["workspace_id", "item_id"], "content_items", ["workspace_id", "id"], "restrict"],
  [contentFacts, "content_facts_version_item_fk", ["workspace_id", "item_id", "version_id"], "content_versions", ["workspace_id", "item_id", "id"], "restrict"],
  [contentReviews, "content_reviews_item_tenant_fk", ["workspace_id", "item_id"], "content_items", ["workspace_id", "id"], "restrict"],
  [contentReviews, "content_reviews_version_item_fk", ["workspace_id", "item_id", "version_id"], "content_versions", ["workspace_id", "item_id", "id"], "restrict"],
  [contentReviews, "content_reviews_reviewer_tenant_fk", ["workspace_id", "reviewer_id"], "users", ["workspace_id", "id"], "restrict"],
  [contentGateResults, "content_gate_results_item_tenant_fk", ["workspace_id", "item_id"], "content_items", ["workspace_id", "id"], "restrict"],
  [contentGateResults, "content_gate_results_version_item_fk", ["workspace_id", "item_id", "version_id"], "content_versions", ["workspace_id", "item_id", "id"], "restrict"],
  [publicationTargets, "publication_targets_project_tenant_fk", ["workspace_id", "project_id"], "projects", ["workspace_id", "id"], "restrict"],
  [publicationTargets, "publication_targets_credential_tenant_fk", ["workspace_id", "credential_id"], "credentials", ["workspace_id", "id"], "restrict"],
  [publications, "publications_item_tenant_fk", ["workspace_id", "item_id"], "content_items", ["workspace_id", "id"], "restrict"],
  [publications, "publications_target_tenant_fk", ["workspace_id", "target_id"], "publication_targets", ["workspace_id", "id"], "restrict"],
  [publications, "publications_version_item_fk", ["workspace_id", "item_id", "version_id"], "content_versions", ["workspace_id", "item_id", "id"], "restrict"],
  [publications, "publications_requester_tenant_fk", ["workspace_id", "requested_by"], "users", ["workspace_id", "id"], "restrict"],
  [publicationAttempts, "publication_attempts_publication_tenant_fk", ["workspace_id", "publication_id"], "publications", ["workspace_id", "id"], "cascade"],
  [contentAssets, "content_assets_item_tenant_fk", ["workspace_id", "item_id"], "content_items", ["workspace_id", "id"], "restrict"],
  [contentAssets, "content_assets_version_item_fk", ["workspace_id", "item_id", "version_id"], "content_versions", ["workspace_id", "item_id", "id"], "restrict"],
  [contentSchedules, "content_schedules_project_tenant_fk", ["workspace_id", "project_id"], "projects", ["workspace_id", "id"], "restrict"],
  [contentSchedules, "content_schedules_item_tenant_fk", ["workspace_id", "item_id"], "content_items", ["workspace_id", "id"], "restrict"],
  [contentSchedules, "content_schedules_creator_tenant_fk", ["workspace_id", "created_by"], "users", ["workspace_id", "id"], "restrict"],
  [scheduleOccurrences, "schedule_occurrences_schedule_tenant_fk", ["workspace_id", "schedule_id"], "content_schedules", ["workspace_id", "id"], "cascade"],
  [strategyRecommendations, "strategy_recommendations_project_tenant_fk", ["workspace_id", "project_id"], "projects", ["workspace_id", "id"], "restrict"],
  [strategyRecommendations, "strategy_recommendations_item_tenant_fk", ["workspace_id", "item_id"], "content_items", ["workspace_id", "id"], "set null"],
  [contentRefreshEvents, "content_refresh_events_item_tenant_fk", ["workspace_id", "item_id"], "content_items", ["workspace_id", "id"], "restrict"],
  [contentRefreshEvents, "content_refresh_events_from_version_item_fk", ["workspace_id", "item_id", "from_version_id"], "content_versions", ["workspace_id", "item_id", "id"], "restrict"],
  [contentRefreshEvents, "content_refresh_events_to_version_item_fk", ["workspace_id", "item_id", "to_version_id"], "content_versions", ["workspace_id", "item_id", "id"], "restrict"],
  [contentKeywordClaims, "content_keyword_claims_version_tenant_fk", ["workspace_id", "version_id"], "content_versions", ["workspace_id", "id"], "cascade"],
] as const;

describe("schema mirrors deployed SQL hardening", () => {
  it.each(tenantRelationships)(
    "%s declares %s",
    (table, name, columns, foreignTable, foreignColumns, onDelete) => {
      expect(foreignKeys(table)).toContainEqual({
        name,
        columns: [...columns],
        notNull: columns.map((column) => !nullableForeignKeyColumns.has(`${name}:${column}`)),
        foreignTable,
        foreignColumns: [...foreignColumns],
        onDelete,
      });
    },
  );

  it.each([
    [users, "users_workspace_id_id_uq"],
    [projects, "projects_workspace_id_id_uq"],
    [credentials, "credentials_workspace_id_id_uq"],
    [contentItems, "content_items_workspace_id_id_uq"],
    [contentVersions, "content_versions_workspace_id_id_uq"],
    [contentVersions, "content_versions_workspace_item_id_uq"],
    [publicationTargets, "publication_targets_workspace_id_id_uq"],
    [publications, "publications_workspace_id_id_uq"],
    [contentSchedules, "content_schedules_workspace_id_id_uq"],
  ] as const)("declares supporting unique index %s", (table, name) => {
    const expectedColumns = name === "content_versions_workspace_item_id_uq"
      ? ["workspace_id", "item_id", "id"]
      : ["workspace_id", "id"];
    expect(uniqueIndex(table, name)).toEqual(expectedColumns);
  });

  it("indexes nullable recommendation expiry using the persisted query shape", () => {
    expect(tableIndex(
      strategyRecommendations,
      "strategy_recommendations_expiry_idx",
      false,
    )).toEqual(["workspace_id", "project_id", "status", "expires_at"]);
    expect(strategyRecommendations.expiresAt.getSQLType()).toBe("timestamp with time zone");
    expect(strategyRecommendations.expiresAt).toMatchObject({ notNull: false });
  });

  it("persists a nullable jsonb release artifact before provider calls", () => {
    expect(publications.releaseArtifact.name).toBe("release_artifact");
    expect(publications.releaseArtifact.getSQLType()).toBe("jsonb");
    expect(publications.releaseArtifact).toMatchObject({ notNull: false });
  });

  it("keeps budget and usage money at ledger precision", () => {
    for (const column of [providerBudgets.limitAmount, providerBudgets.usedAmount, providerBudgets.reservedAmount, providerUsageLedger.amount]) {
      expect(column).toMatchObject({ precision: 12, scale: 6 });
    }
  });
});
