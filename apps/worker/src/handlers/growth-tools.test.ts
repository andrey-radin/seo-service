import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { articlePlainText, auditNearDuplicate, type ContentArticle, type DuplicateCandidate } from "@seo/content";
import type { Database } from "@seo/db";
import { afterEach, describe, expect, it } from "vitest";
import type { ContentRunContext } from "./content-store";
import {
  LOCAL_COVER_HEIGHT,
  LOCAL_COVER_LICENSE,
  LOCAL_COVER_WIDTH,
  auditPersistedNearDuplicates,
  buildGrowthRecommendations,
  scoreRefreshCandidate,
  createGrowthAdviceHandler,
  createImageCoverHandler,
  createNearDuplicateAuditHandler,
  escapeXml,
  extractDuplicateCandidate,
  type GrowthAssetRecord,
  type GrowthDuplicateVersion,
  type GrowthEvidenceSnapshot,
  type GrowthFindingEvidence,
  type GrowthGateEvidence,
  type GrowthPublicationEvidence,
  type GrowthRecommendationInput,
  type GrowthToolsRepository,
  type LocalCoverRecord,
  type PersistedGrowthRecommendation,
} from "./growth-tools";
import { createMemoryStore, createTestContext } from "./test-support";

const PROJECT = randomUUID();
const WORKSPACE = randomUUID();
const USER = randomUUID();
const NOW = new Date("2026-11-26T12:00:00.000Z");
const tempDirs: string[] = [];

function tempDir(): string {
  const path = mkdtempSync(join(tmpdir(), "seo-growth-tools-"));
  tempDirs.push(path);
  return path;
}

afterEach(() => {
  for (const path of tempDirs.splice(0)) rmSync(path, { recursive: true, force: true });
});

function context(manifest: Record<string, unknown> = {}): ContentRunContext {
  return {
    db: {} as Database,
    actor: { userId: USER, workspaceId: WORKSPACE, role: "user" },
    projectId: PROJECT,
    manifest,
  };
}

function version(input: Partial<GrowthDuplicateVersion> & { itemId: string; versionId: string; content: unknown }): GrowthDuplicateVersion {
  return {
    workspaceId: WORKSPACE,
    projectId: PROJECT,
    slug: input.itemId,
    primaryUrl: `https://example.test/${input.itemId}`,
    itemStatus: "draft",
    versionNo: 1,
    stage: "draft",
    schemaVersion: "content-article.v1",
    ...input,
  };
}

function article(title: string, slug: string, body: string): ContentArticle {
  return {
    title,
    slug,
    metaTitle: title,
    metaDescription: "Описание статьи для проверки сохранённой версии.",
    intro: body,
    sections: [
      { heading: "Первый раздел", level: 2, paragraphs: [body], bullets: [] },
      { heading: "Второй раздел", level: 2, paragraphs: [body], bullets: [] },
      { heading: "Третий раздел", level: 2, paragraphs: [body], bullets: [] },
    ],
    faq: [],
    keyPhrases: [],
    cta: null,
    notes: [],
    citations: [],
  };
}

const BODY = "один два три четыре пять шесть семь восемь девять десять одиннадцать двенадцать тринадцать четырнадцать пятнадцать шестнадцать";

function emptyEvidence(): GrowthEvidenceSnapshot {
  return { gates: [], publications: [], findings: [], truncated: { gates: false, publications: false, findings: false } };
}

function memoryRepository(seed: GrowthEvidenceSnapshot = emptyEvidence()) {
  const state = {
    versions: [] as GrowthDuplicateVersion[],
    duplicateTruncated: false,
    evidence: seed,
    ownershipError: false,
    saveError: false,
    assets: [] as GrowthAssetRecord[],
    recommendations: new Map<string, PersistedGrowthRecommendation>(),
    saveCoverCalls: 0,
    saveRecommendationCalls: 0,
  };
  const repository: GrowthToolsRepository = {
    async listDuplicateVersions() {
      return { versions: state.versions, truncated: state.duplicateTruncated };
    },
    async assertCoverOwnership() {
      if (state.ownershipError) throw new Error("foreign item/version");
    },
    async saveCover(_context, input: LocalCoverRecord) {
      state.saveCoverCalls += 1;
      if (state.saveError) throw new Error("asset db unavailable");
      const existing = state.assets.find((asset) => asset.metadata.dedupeKey === input.metadata.dedupeKey);
      if (existing) return { asset: existing, reused: true };
      const asset: GrowthAssetRecord = {
        ...input,
        id: randomUUID(),
        workspaceId: WORKSPACE,
        url: null,
        createdAt: NOW,
      };
      state.assets.push(asset);
      return { asset, reused: false };
    },
    async readEvidence() {
      return state.evidence;
    },
    async saveRecommendations(_context, input) {
      state.saveRecommendationCalls += 1;
      const recommendations: PersistedGrowthRecommendation[] = [];
      let created = 0;
      let updated = 0;
      let reused = 0;
      for (const recommendation of input.recommendations) {
        const existing = state.recommendations.get(recommendation.dedupeKey);
        if (existing) {
          if (existing.status !== "open") {
            reused += 1;
            recommendations.push(existing);
            continue;
          }
          const changed = existing.expiresAt?.getTime() !== input.expiresAt.getTime();
          if (changed) {
            existing.expiresAt = input.expiresAt;
            existing.updatedAt = input.now;
            updated += 1;
          } else reused += 1;
          recommendations.push(existing);
          continue;
        }
        const row: PersistedGrowthRecommendation = {
          ...recommendation,
          id: randomUUID(),
          itemId: recommendation.itemId ?? null,
          data: { ...recommendation.data, dedupeKey: recommendation.dedupeKey },
          status: "open",
          expiresAt: input.expiresAt,
          createdAt: input.now,
          updatedAt: input.now,
        };
        state.recommendations.set(recommendation.dedupeKey, row);
        recommendations.push(row);
        created += 1;
      }
      return { recommendations, created, updated, reused };
    },
  };
  return { state, repository };
}

function options(repository: GrowthToolsRepository, reportsDir: string) {
  const memory = createMemoryStore();
  return {
    memory,
    store: memory.store,
    options: {
      contentStore: { withRun: async <T>(_runId: string, operation: (ctx: ContentRunContext) => Promise<T>) => operation(context()) },
      repository,
      now: () => NOW,
    },
    reportsDir,
  };
}

describe("near_duplicate_audit handler", () => {
  it("reuses the title/body/5-gram thresholds for project-owned article versions", async () => {
    const first = version({ itemId: randomUUID(), versionId: randomUUID(), content: article("Общий заголовок", "first", BODY) });
    const second = version({ itemId: randomUUID(), versionId: randomUUID(), content: article("Общий заголовок", "second", BODY) });
    const { state, repository } = memoryRepository();
    state.versions = [first, second];
    const { memory, store, options: handlerOptions } = options(repository, tempDir());
    const { ctx, job } = createTestContext({ kind: "near_duplicate_audit", payload: { projectId: PROJECT } });

    const result = await createNearDuplicateAuditHandler(store, handlerOptions).handle(ctx);

    expect(result?.completeness).toBe(1);
    const report = memory.state.manifests.get(job.runId)?.nearDuplicateAudit as {
      status: string;
      matches: Array<{ containment: number; titleSimilarity: number; jaccard: number }>;
    };
    expect(report.status).toBe("done");
    expect(report.matches).toHaveLength(1);
    expect(report.matches[0]).toMatchObject({ containment: 1, titleSimilarity: 1, jaccard: 1 });
  });

  it("compares only HTML <main>, ignoring navigation/footer duplication", async () => {
    const html = (nav: string) => `<html><head><title>Одинаковый title</title></head><body>${nav}<main><p>${BODY}</p></main><footer>${nav}</footer></body></html>`;
    const first = version({ itemId: randomUUID(), versionId: randomUUID(), content: html("навигация первая") });
    const second = version({ itemId: randomUUID(), versionId: randomUUID(), content: html("навигация вторая") });
    const { state, repository } = memoryRepository();
    state.versions = [first, second];
    const report = await auditPersistedNearDuplicates({
      context: context(), query: { projectId: PROJECT, maxItems: 200 }, repository, now: NOW,
    });
    expect(report.status).toBe("done");
    expect(report.matches).toHaveLength(1);
    expect(report.matches[0]).toMatchObject({ containment: 1, titleSimilarity: 1, jaccard: 1 });
  });

  it("reports missing <main> honestly instead of treating the page as unique", async () => {
    const rows = [
      version({ itemId: randomUUID(), versionId: randomUUID(), content: `<html><body><p>${BODY}</p></body></html>` }),
      version({ itemId: randomUUID(), versionId: randomUUID(), content: article("Статья", "second", BODY) }),
    ];
    const { state, repository } = memoryRepository();
    state.versions = rows;
    const report = await auditPersistedNearDuplicates({
      context: context(), query: { projectId: PROJECT, maxItems: 200 }, repository, now: NOW,
    });
    expect(report.status).toBe("unavailable");
    expect(report.matches).toEqual([]);
    expect(report.skippedVersions[0]?.reason).toBe("html_main_missing");
  });

  it("rejects cross-tenant repository rows before comparison or persistence", async () => {
    const { state, repository } = memoryRepository();
    state.versions = [
      version({ itemId: randomUUID(), versionId: randomUUID(), workspaceId: randomUUID(), content: article("A", "a", BODY) }),
      version({ itemId: randomUUID(), versionId: randomUUID(), content: article("A", "b", BODY) }),
    ];
    const { memory, store, options: handlerOptions } = options(repository, tempDir());
    const { ctx, job } = createTestContext({ kind: "near_duplicate_audit", payload: { projectId: PROJECT } });
    await expect(createNearDuplicateAuditHandler(store, handlerOptions).handle(ctx))
      .rejects.toMatchObject({ code: "no_rights" });
    expect(memory.state.manifests.has(job.runId)).toBe(false);
  });

  it("uses an exact requested source version and marks limited audits partial", async () => {
    const source = version({ itemId: randomUUID(), versionId: randomUUID(), content: article("A", "a", BODY) });
    const candidate = version({ itemId: randomUUID(), versionId: randomUUID(), content: article("A", "b", BODY) });
    const { state, repository } = memoryRepository();
    state.versions = [source, candidate];
    state.duplicateTruncated = true;
    const report = await auditPersistedNearDuplicates({
      context: context(),
      query: { projectId: PROJECT, maxItems: 2, sourceItemId: source.itemId, sourceVersionId: source.versionId },
      repository,
      now: NOW,
    });
    expect(report.status).toBe("partial");
    expect(report.source).toEqual({ itemId: source.itemId, versionId: source.versionId });
    expect(report.matches[0]).toMatchObject({ sourceVersionId: source.versionId, candidateVersionId: candidate.versionId });
  });

  it("extracts article sections and rejects unsupported content shapes", () => {
    expect(extractDuplicateCandidate(article("Title", "slug", BODY), "/slug")).toMatchObject({
      ok: true, value: { extraction: "article_sections" },
    });
    expect(extractDuplicateCandidate({ title: "not an article" }, "/slug")).toEqual({ ok: false, reason: "unsupported_article_version" });
  });
});

describe("image_cover handler", () => {
  it("writes a safe deterministic SVG and records all asset metadata/ownership", async () => {
    const dir = tempDir();
    const { state, repository } = memoryRepository();
    const { store, options: handlerOptions } = options(repository, dir);
    const payload = {
      projectId: PROJECT,
      itemId: randomUUID(),
      versionId: randomUUID(),
      title: `Заголовок </text><script>alert(1)</script> & "тест" \u0000`,
      brand: `Бренд & <ООО>`,
      subtitle: "Подзаголовок <без разметки>",
      alt: "Альтернативный текст",
    };
    const { ctx } = createTestContext({
      kind: "image_cover", payload, reportsDir: dir,
    });

    await createImageCoverHandler(store, handlerOptions).handle(ctx);
    const asset = state.assets[0]!;
    const svg = readFileSync(asset.path, "utf8");
    expect(svg).not.toContain("<script>");
    expect(svg).not.toContain("\u0000");
    expect(svg).toContain("&lt;script&gt;");
    expect(svg).toContain(`width="${LOCAL_COVER_WIDTH}" height="${LOCAL_COVER_HEIGHT}"`);
    expect(svg).not.toMatch(/(?:href|src)=["']https?:/iu);
    expect(asset).toMatchObject({
      workspaceId: WORKSPACE, itemId: payload.itemId, versionId: payload.versionId,
      kind: "cover", alt: payload.alt, license: LOCAL_COVER_LICENSE,
      mimeType: "image/svg+xml", width: LOCAL_COVER_WIDTH, height: LOCAL_COVER_HEIGHT,
      status: "ready", url: null,
    });
    expect(asset.metadata).toMatchObject({ provider: "local_svg", template: "local-svg-cover.v1" });

    await createImageCoverHandler(store, handlerOptions).handle(ctx);
    expect(state.assets).toHaveLength(1);
    expect(state.saveCoverCalls).toBe(2);
    expect(readFileSync(asset.path, "utf8")).toBe(svg);
  });

  it("fails before writing when item/version ownership is invalid", async () => {
    const dir = tempDir();
    const { state, repository } = memoryRepository();
    state.ownershipError = true;
    const { store, options: handlerOptions } = options(repository, dir);
    const { ctx } = createTestContext({
      kind: "image_cover", reportsDir: dir,
      payload: { projectId: PROJECT, itemId: randomUUID(), versionId: randomUUID(), title: "Cover" },
    });
    await expect(createImageCoverHandler(store, handlerOptions).handle(ctx)).rejects.toThrow("foreign item/version");
    expect(state.saveCoverCalls).toBe(0);
  });

  it("does not report success or leave its newly written file when persistence fails", async () => {
    const dir = tempDir();
    const { state, repository } = memoryRepository();
    state.saveError = true;
    const { store, options: handlerOptions } = options(repository, dir);
    const { ctx } = createTestContext({
      kind: "image_cover", reportsDir: dir,
      payload: { projectId: PROJECT, itemId: randomUUID(), versionId: randomUUID(), title: "Cover" },
    });
    await expect(createImageCoverHandler(store, handlerOptions).handle(ctx)).rejects.toThrow("asset db unavailable");
    expect(state.assets).toEqual([]);
    expect(readdirSync(dir, { recursive: true }).some((name) => String(name).endsWith(".svg"))).toBe(false);
  });

  it("escapes XML metacharacters and strips invalid XML controls", () => {
    expect(escapeXml(`<&>"'\u0000\u0008`)).toBe("&lt;&amp;&gt;&quot;&apos;");
  });
});

describe("growth_advice handler", () => {
  function evidence(): GrowthEvidenceSnapshot {
    const gate: GrowthGateEvidence = {
      workspaceId: WORKSPACE, projectId: PROJECT, id: randomUUID(), itemId: randomUUID(), versionId: randomUUID(),
      gateId: "duplicates", status: "fail", evaluatorVersion: "content-gates.v1", evidenceRefs: ["sha256:gate"], createdAt: NOW,
    };
    const failed: GrowthPublicationEvidence = {
      workspaceId: WORKSPACE, projectId: PROJECT, id: randomUUID(), itemId: randomUUID(), versionId: randomUUID(),
      operation: "publish", status: "failed", error: "adapter timeout", liveVerifiedAt: null,
      publishedAt: null, updatedAt: new Date(NOW.getTime() - 1_000),
    };
    const stale: GrowthPublicationEvidence = {
      ...failed, id: randomUUID(), status: "published", error: null,
      liveVerifiedAt: new Date("2026-01-01T00:00:00.000Z"), updatedAt: new Date(NOW.getTime() - 2_000),
    };
    const finding: GrowthFindingEvidence = {
      workspaceId: WORKSPACE, projectId: PROJECT, id: randomUUID(), runId: randomUUID(),
      ruleId: "description_missing", severity: "critical", url: "https://example.test/a",
      evidenceRefs: ["sha256:finding"], createdAt: new Date(NOW.getTime() - 3_000),
    };
    return {
      gates: [gate], publications: [failed, stale], findings: [finding],
      truncated: { gates: false, publications: false, findings: false },
    };
  }

  it("persists prioritized expiring recommendations from real evidence and is idempotent", async () => {
    const { state, repository } = memoryRepository(evidence());
    const { store, options: handlerOptions } = options(repository, tempDir());
    const { ctx } = createTestContext({
      kind: "growth_advice", payload: { projectId: PROJECT, lookbackDays: 28, expiresInDays: 14 },
    });
    const handler = createGrowthAdviceHandler(store, handlerOptions);

    await handler.handle(ctx);
    await handler.handle(ctx);

    expect(state.recommendations.size).toBe(4);
    expect([...state.recommendations.values()].map((row) => row.priority)).toEqual([1, 1, 1, 2]);
    expect([...state.recommendations.values()].every((row) => row.expiresAt?.toISOString() === "2026-12-10T12:00:00.000Z")).toBe(true);
    expect([...state.recommendations.values()].every((row) => row.evidenceRefs.length > 0)).toBe(true);
    expect([...state.recommendations.values()].map((row) => row.type)).toEqual(expect.arrayContaining([
      "fix_blocking_gate", "publication_failure", "publication_verification", "audit_finding",
    ]));
    expect(state.saveRecommendationCalls).toBe(2);
  });

  it("returns an honest empty report when no persisted evidence exists", async () => {
    const { state, repository } = memoryRepository();
    const { memory, store, options: handlerOptions } = options(repository, tempDir());
    const { ctx, job } = createTestContext({ kind: "growth_advice", payload: { projectId: PROJECT } });
    const result = await createGrowthAdviceHandler(store, handlerOptions).handle(ctx);
    expect(result?.completeness).toBe(1);
    expect(state.recommendations.size).toBe(0);
    expect(memory.state.manifests.get(job.runId)?.growthAdvice).toMatchObject({ status: "done", candidateCount: 0 });
  });

  it("rejects foreign evidence and marks capped results partial", async () => {
    const foreign = evidence();
    foreign.gates[0]!.workspaceId = randomUUID();
    const { state, repository } = memoryRepository(foreign);
    const { store, options: handlerOptions } = options(repository, tempDir());
    const { ctx } = createTestContext({ kind: "growth_advice", payload: { projectId: PROJECT } });
    await expect(createGrowthAdviceHandler(store, handlerOptions).handle(ctx)).rejects.toMatchObject({ code: "no_rights" });
    expect(state.recommendations.size).toBe(0);

    const capped = memoryRepository(evidence());
    capped.state.evidence.truncated.findings = true;
    const second = options(capped.repository, tempDir());
    const secondContext = createTestContext({ kind: "growth_advice", payload: { projectId: PROJECT } });
    const result = await createGrowthAdviceHandler(second.store, second.options).handle(secondContext.ctx);
    expect(result?.completeness).toBe(0.5);
  });

  it("prioritizes failures before stale verification and groups repeated findings", () => {
    const snapshot = evidence();
    const duplicate = { ...snapshot.findings[0]!, id: randomUUID() };
    snapshot.findings.push(duplicate);
    const recommendations = buildGrowthRecommendations(snapshot);
    expect(recommendations.map((entry) => entry.priority)).toEqual([1, 1, 1, 2]);
    expect(recommendations.filter((entry) => entry.type === "audit_finding")).toHaveLength(1);
    expect(recommendations.find((entry) => entry.type === "audit_finding")?.data.count).toBe(2);
    expect(recommendations.find((entry) => entry.type === "audit_finding")?.dedupeKey)
      .toBe("finding:description_missing:https://example.test/a");
    expect(recommendations.every((entry: GrowthRecommendationInput) => entry.evidenceRefs.length > 0)).toBe(true);
  });

  it("scores refresh from age, verification, gates, facts and position decline", () => {
    const score = scoreRefreshCandidate({
      ageDays: 220,
      verificationAgeDays: 120,
      blockingGateFailures: 2,
      factIssues: 3,
      recentRefreshes: 0,
      positionDrop: 8,
    });
    expect(score.score).toBeGreaterThanOrEqual(70);
    expect(score.priority).toBe(1);
    expect(score.reasons).toEqual(expect.arrayContaining([
      "age>=180d",
      "verification>90d",
      "blocking_gates>=1",
      "fact_issues>=1",
      "position_drop>=5",
    ]));
  });

  it("creates a refresh candidate for an old live publication without changing content", () => {
    const snapshot = evidence();
    snapshot.publications = [{
      ...snapshot.publications[1]!,
      status: "published",
      publishedAt: new Date("2025-01-01T00:00:00.000Z"),
      liveVerifiedAt: new Date("2026-11-01T00:00:00.000Z"),
    }];

    const recommendations = buildGrowthRecommendations(snapshot, { now: NOW });
    expect(recommendations.find((entry) => entry.type === "refresh_candidate")).toMatchObject({
      itemId: snapshot.publications[0]!.itemId,
      priority: 2,
      evidenceRefs: [`publication:${snapshot.publications[0]!.id}`],
      data: { versionId: snapshot.publications[0]!.versionId, publishedAt: "2025-01-01T00:00:00.000Z" },
    });
  });
});

describe("growth tool lane boundary", () => {
  it("rejects browser lane instead of pretending a local result is available", async () => {
    const { repository } = memoryRepository();
    const { store, options: handlerOptions } = options(repository, tempDir());
    const { ctx } = createTestContext({
      kind: "near_duplicate_audit", lane: "browser", payload: { projectId: PROJECT },
    });
    await expect(createNearDuplicateAuditHandler(store, handlerOptions).handle(ctx))
      .rejects.toMatchObject({ code: "engine_unavailable" });
  });

  it("detects duplicated visible article text even when metadata differs", async () => {
    const duplicate = article("Другой SEO-заголовок", "second", BODY);
    duplicate.metaTitle = "Совсем другое meta title";
    duplicate.metaDescription = "Другое описание без повторения основного текста статьи.";
    duplicate.faq = [{ question: "Другой вопрос", answer: "Другой ответ" }];
    const stateRows = [
      version({ itemId: randomUUID(), versionId: randomUUID(), content: article("Первый заголовок", "first", BODY) }),
      version({ itemId: randomUUID(), versionId: randomUUID(), content: duplicate }),
    ];
    const { state, repository } = memoryRepository();
    state.versions = stateRows;
    const report = await auditPersistedNearDuplicates({
      context: context(),
      query: { projectId: PROJECT, maxItems: 200 },
      repository,
      now: NOW,
    });
    expect(report.status).toBe("done");
    expect(report.matches).toHaveLength(1);
    expect(report.matches[0]?.containment).toBeGreaterThan(0.9);
  });

  it("does not classify shared FAQ boilerplate as a duplicate body", () => {
    const sharedFaq = [{ question: "Как заказать?", answer: "Оставьте контакты на сайте." }];
    const first = { ...article("Первая статья", "first", "один два три четыре пять шесть семь восемь девять десять"), faq: sharedFaq };
    const second = {
      ...article("Вторая статья", "second", "одиннадцать двенадцать тринадцать четырнадцать пятнадцать шестнадцать семнадцать восемнадцать девятнадцать двадцать"),
      faq: sharedFaq,
    };
    const candidates: DuplicateCandidate[] = [first, second].map((entry) => ({
      id: entry.slug,
      url: `/${entry.slug}`,
      title: entry.title,
      mainText: articlePlainText(entry),
    }));
    expect(auditNearDuplicate(candidates[0]!, [candidates[1]!])).toEqual([]);
  });
});
