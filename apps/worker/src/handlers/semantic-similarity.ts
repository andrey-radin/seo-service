import { createHash } from "node:crypto";
import { z } from "zod";
import {
  clusterBySimilarity,
  extractPageFacts,
  pairsAboveThreshold,
  type PageFacts,
  type RuleFinding,
} from "@seo/core";
import { createEmbeddingProvider } from "@seo/llm";
import { JobError, uuidSchema } from "@seo/shared";
import { createEvidenceHtmlReader } from "./extra-audit";
import { mapWithConcurrency } from "./concurrency";
import { toFindingRecords } from "./crawl";
import type { DomainStore } from "./store";
import type { HandlerResult, JobContext, JobHandler } from "./types";

/**
 * Семантическая близость страниц (docs/specs/semantic-page-similarity.md):
 * эмбеддинги title+description+начало текста каждой crawl-страницы →
 * pgvector top-K → пары выше порога → union-find кластеры →
 * findings `semantic_near_duplicate`.
 *
 * Векторы хранятся в общей таблице embedding_vectors с kind="page"
 * (doc_ref = url): страница живёт дольше одного прогона, поэтому
 * kind-фильтр не даёт embedding_build (kind=doc) затирать page-векторы.
 */

const PAGE_KIND = "page";
const TEXT_CHARS = 2_000;
const MIN_TEXT_CHARS = 80;
const TOP_K = 10;

const inputSchema = z.object({
  projectId: uuidSchema,
  /** Прогон с crawl_pages; по умолчанию — последний такой прогон проекта. */
  runId: uuidSchema.optional(),
  threshold: z.number().min(0.5).max(1).optional(),
});

export interface SemanticSimilarityOptions {
  providerFactory?: (env: JobContext["env"]) => ReturnType<typeof createEmbeddingProvider>;
  readEvidenceHtml?: (ref: string) => Promise<string | null>;
  maxPages?: number;
}

interface PageVectorSource {
  url: string;
  title: string;
  text: string;
}

function pageText(facts: PageFacts): string {
  const head = [facts.title ?? "", facts.description ?? ""].filter(Boolean).join("\n");
  return `${head}\n${facts.text.slice(0, TEXT_CHARS)}`.trim();
}

export function createSemanticSimilarityHandler(
  store: DomainStore,
  options: SemanticSimilarityOptions = {},
): JobHandler {
  return {
    id: "semantic_similarity",
    kinds: ["semantic_similarity"],

    async handle(ctx: JobContext): Promise<HandlerResult | void> {
      if (ctx.job.lane !== "service") {
        throw new JobError("engine_unavailable", "semantic_similarity: только service-lane");
      }
      const parsed = inputSchema.safeParse(ctx.job.payload);
      if (!parsed.success) {
        throw new JobError("validation", `semantic_similarity: ${parsed.error.issues[0]?.message ?? "invalid input"}`);
      }
      const { projectId } = parsed.data;
      const threshold = parsed.data.threshold ?? ctx.env.SEMANTIC_SIMILARITY_THRESHOLD ?? 0.85;

      const sourceRunId = parsed.data.runId ?? (await store.latestCrawlRunId(projectId));
      if (sourceRunId === null) {
        await store.updateRunManifest(ctx.job.runId, {
          semanticSimilarity: { status: "no_data", reason: "no crawl run", projectId },
        });
        return { completeness: 0 };
      }

      const maxPages = options.maxPages ?? 2_000;
      const pages = (await store.listCrawlPages(sourceRunId, maxPages)).filter(
        (page) =>
          page.evidenceRef !== null &&
          page.status !== null &&
          page.status >= 200 &&
          page.status < 400,
      );
      if (pages.length < 2) {
        await store.updateRunManifest(ctx.job.runId, {
          semanticSimilarity: {
            status: "no_data",
            reason: "less than 2 auditable pages",
            projectId,
            sourceRunId,
          },
        });
        return { completeness: 0 };
      }

      const readHtml =
        options.readEvidenceHtml ??
        createEvidenceHtmlReader(ctx.env.EVIDENCE_DIR);

      const sources: PageVectorSource[] = [];
      const evidenceByUrl = new Map<string, string>();
      let skippedUnreadable = 0;
      await mapWithConcurrency(pages, 8, async (page) => {
        if (ctx.signal.aborted) throw new JobError("cancelled", "semantic_similarity aborted");
        const ref = page.evidenceRef;
        if (ref === null) return;
        const html = await readHtml(ref);
        if (html === null) {
          skippedUnreadable += 1;
          return;
        }
        const facts = extractPageFacts(html, page.url);
        facts.finalUrl = page.finalUrl ?? page.url;
        const text = pageText(facts);
        if (text.length < MIN_TEXT_CHARS) return;
        sources.push({ url: page.url, title: facts.title ?? "", text });
        evidenceByUrl.set(page.url, ref);
        if (page.finalUrl) evidenceByUrl.set(page.finalUrl, ref);
      });

      if (sources.length < 2) {
        await store.updateRunManifest(ctx.job.runId, {
          semanticSimilarity: {
            status: "no_data",
            reason: "less than 2 pages with readable text",
            projectId,
            sourceRunId,
            skippedUnreadable,
          },
        });
        return { completeness: 0 };
      }

      const provider = options.providerFactory
        ? options.providerFactory(ctx.env)
        : createEmbeddingProvider(ctx.env);
      const texts = sources.map((source) => source.text);
      const vectors = await provider.embed(texts);
      if (vectors.length !== sources.length) {
        throw new JobError("validation", "semantic_similarity: число векторов не совпало с текстами");
      }

      const rows = sources.map((source, index) => ({
        docRef: source.url,
        kind: PAGE_KIND,
        title: source.title.slice(0, 500),
        contentHash: createHash("sha256").update(texts[index] ?? "").digest("hex"),
        embedding: vectors[index] ?? [],
      }));
      const written = await store.replaceProjectEmbeddings({
        projectId,
        model: provider.model,
        kind: PAGE_KIND,
        rows,
      });

      // top-K соседей для каждой страницы среди page-векторов проекта.
      const neighborLists: Array<{
        id: string;
        neighbors: Array<{ id: string; similarity: number }>;
      }> = [];
      for (const [index, source] of sources.entries()) {
        if (ctx.signal.aborted) throw new JobError("cancelled", "semantic_similarity aborted");
        const hits = await store.searchProjectEmbeddings({
          projectId,
          model: provider.model,
          kind: PAGE_KIND,
          embedding: vectors[index] ?? [],
          limit: TOP_K + 1,
        });
        neighborLists.push({
          id: source.url,
          neighbors: hits
            .filter((hit) => hit.docRef !== source.url)
            .slice(0, TOP_K)
            .map((hit) => ({ id: hit.docRef, similarity: hit.similarity })),
        });
      }

      const pairs = pairsAboveThreshold(neighborLists, threshold);
      const clusters = clusterBySimilarity(pairs);

      const findings: RuleFinding[] = clusters.map((cluster) => ({
        ruleId: "semantic_near_duplicate",
        severity: "warning",
        url: cluster.members[0]!,
        message: `Семантический кластер из ${cluster.members.length} страниц (max similarity ${cluster.maxSimilarity.toFixed(3)})`,
        data: {
          clusterSize: cluster.members.length,
          maxSimilarity: Number(cluster.maxSimilarity.toFixed(4)),
          threshold,
          members: cluster.members.slice(0, 20),
        },
      }));

      const persisted = await store.replaceFindings(
        ctx.job.runId,
        ["semantic_near_duplicate"],
        toFindingRecords(findings, evidenceByUrl),
      );

      await store.updateRunManifest(ctx.job.runId, {
        semanticSimilarity: {
          status: "ok",
          projectId,
          sourceRunId,
          model: provider.model,
          threshold,
          pagesScanned: pages.length,
          pagesEmbedded: written,
          skippedUnreadable,
          pairs: pairs.length,
          clusters: clusters.length,
          findings: persisted,
        },
      });
      ctx.log.info("semantic_similarity finished", {
        pages: sources.length,
        pairs: pairs.length,
        clusters: clusters.length,
      });
      return { completeness: sources.length > 0 ? 1 : 0 };
    },
  };
}
