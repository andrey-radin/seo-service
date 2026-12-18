import { createHash } from "node:crypto";
import { z } from "zod";
import { createEmbeddingProvider, type EmbeddingProvider } from "@seo/llm";
import { buildProjectDocs } from "@seo/retrieval";
import { JobError, uuidSchema, type Env } from "@seo/shared";
import { loadDigest } from "./chat";
import type { DomainStore } from "./store";
import type { HandlerResult, JobContext, JobHandler } from "./types";

/**
 * F-T3-02: построение векторных подписей фрагментов проекта.
 * Действие service-lane: провайдер по умолчанию локальный (feature hashing),
 * внешний — только если задан EMBEDDING_PROVIDER=openai + ключ. Результат
 * идемпотентен: повтор перезаписывает векторы проекта выбранной модели.
 */

const inputSchema = z.object({ projectId: uuidSchema });

export interface EmbeddingBuildOptions {
  /** Инъекция провайдера для тестов; по умолчанию — выбор из env. */
  providerFactory?: (env: Env) => EmbeddingProvider;
}

export function createEmbeddingBuildHandler(
  store: DomainStore,
  options: EmbeddingBuildOptions = {},
): JobHandler {
  return {
    id: "embedding_build",
    kinds: ["embedding_build"],

    async handle(ctx: JobContext): Promise<HandlerResult | void> {
      if (ctx.job.lane !== "service") {
        throw new JobError("engine_unavailable", "embedding_build: только service-lane");
      }
      const parsed = inputSchema.safeParse(ctx.job.payload);
      if (!parsed.success) {
        throw new JobError("validation", `embedding_build: ${parsed.error.issues[0]?.message ?? "invalid input"}`);
      }
      const { projectId } = parsed.data;
      const provider = options.providerFactory
        ? options.providerFactory(ctx.env)
        : createEmbeddingProvider(ctx.env);

      const digest = await loadDigest(store, projectId);
      const docs = buildProjectDocs(digest);
      if (docs.length === 0) {
        await store.updateRunManifest(ctx.job.runId, {
          embeddingBuild: { status: "no_data", model: provider.model, written: 0, projectId },
        });
        return { completeness: 0 };
      }

      const texts = docs.map((doc) => `${doc.title}\n${doc.text}`);
      const vectors = await provider.embed(texts);
      if (vectors.length !== docs.length) {
        throw new JobError("validation", "embedding_build: число векторов не совпало с фрагментами");
      }
      const rows = docs.map((doc, index) => ({
        docRef: doc.ref,
        kind: doc.kind,
        title: doc.title,
        contentHash: createHash("sha256").update(texts[index] ?? "").digest("hex"),
        embedding: vectors[index] ?? [],
      }));
      const written = await store.replaceProjectEmbeddings({
        projectId,
        model: provider.model,
        rows,
      });
      await store.updateRunManifest(ctx.job.runId, {
        embeddingBuild: {
          status: "ok",
          model: provider.model,
          dimensions: provider.dimensions,
          written,
          projectId,
        },
      });
      ctx.log.info("embedding_build finished", { model: provider.model, written });
      return { completeness: written > 0 ? 1 : 0 };
    },
  };
}
