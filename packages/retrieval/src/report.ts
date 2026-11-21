import type { LlmUsage } from "@seo/llm";
import type { ChatAnswer } from "./schema";
import type { RetrievalKind } from "./types";

/** F-T3-04: отчёт одного вопроса → `manifest.chat[]`. */

export interface ChatCitationResolved {
  ref: string;
  kind: RetrievalKind;
  title: string;
  note: string;
}

export interface ChatRetrievalSummary {
  /** Сколько фрагментов было собрано из данных проекта. */
  docs: number;
  /** Сколько попало в промпт после отбора. */
  hits: number;
  topK: number;
  /** Разбивка собранных фрагментов по источникам. */
  byKind: Partial<Record<RetrievalKind, number>>;
}

export interface ChatReport {
  status: "done" | "unavailable";
  projectId: string;
  question: string;
  model: string | null;
  promptVersion: string;
  retrieval: ChatRetrievalSummary;
  answer: string | null;
  citations: ChatCitationResolved[];
  /** Ссылки, которых нет в выдаче: модель их выдумала, они отброшены. */
  droppedCitations: number;
  insufficientData: boolean;
  followUps: string[];
  /** Маркеры prompt-injection в переданных фрагментах (§9.4). */
  injectionSignals: string[];
  usage: LlmUsage | null;
  costUsd: number | null;
  reason: string | null;
  generatedAt: string;
}

export function toReportAnswer(answer: ChatAnswer): Pick<
  ChatReport,
  "answer" | "insufficientData" | "followUps"
> {
  return {
    answer: answer.answer,
    insufficientData: answer.insufficientData,
    followUps: answer.followUps,
  };
}
