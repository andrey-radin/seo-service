import type { Engine } from "@seo/shared";

/**
 * F-T2-18 §13: нейро-видимость — только накопленная база проверок, без
 * симуляции (§28.8). Модуль ничего не выдумывает: если ответ не получен или
 * разметка движка не распознана, результат помечается честным статусом.
 */

export const NEURO_ENGINES = [
  "yandex",
  "alisa",
  "google",
  "gemini",
  "chatgpt",
  "claude",
  "perplexity",
  "deepseek",
  "qwen",
  "gigachat",
] as const;
export type NeuroEngine = (typeof NEURO_ENGINES)[number];

/** §13.4: лимиты по умолчанию (переопределяются конфигом). */
export const NEURO_LIMITS = {
  /** ≤20 промптов на запуск на движок (патч v3.8.1: включая вариации интентов). */
  maxPromptsPerRun: 20,
  /** 10 движков (патч v3.8.1 §7.1: 9 + qwen legacy). */
  maxEngines: NEURO_ENGINES.length,
  /** Pacing 20–60 с адаптивно (§13.4). */
  pacingMinMs: 20_000,
  pacingMaxMs: 60_000,
  /** Капча/login-wall: пауза + уведомление + таймаут 12 ч. */
  captchaTimeoutMs: 12 * 60 * 60 * 1000,
  /** 1 запрос на движок одновременно (§13.4). */
  concurrencyPerEngine: 1,
} as const;

/** Статусы результата проверки — ровно значения CHECK в `ai_checks.status`. */
export const NEURO_CHECK_STATUSES = [
  "ok",
  "login_required",
  "captcha",
  "unavailable",
  "no_answer",
] as const;
export type NeuroCheckStatus = (typeof NEURO_CHECK_STATUSES)[number];

/**
 * Патч v3.8.1 §2: качество цитирования. Эвристика парсера (бесплатно) или
 * LLM-оценка по квоте; `unknown` — не определить.
 */
export const CITATION_QUALITIES = [
  "primary_source",
  "listed_among_others",
  "passing_mention",
  "negative",
  "unknown",
] as const;
export type CitationQuality = (typeof CITATION_QUALITIES)[number];

/** Цитата из ответа. `position` — 1-based порядок появления в ответе. */
export interface NeuroSource {
  url: string;
  /** Registrable domain (PSL); `null` — домен не распознан. */
  domain: string | null;
  title: string | null;
  position: number;
}

export interface NeuroLink {
  href: string;
  text: string;
}

/** «Сырой» снимок ответа: транспорт отдаёт, парсер разбирает. */
export interface NeuroSnapshot {
  engine: NeuroEngine;
  finalUrl: string;
  html: string;
  /** Видимый текст ответа (без хрома интерфейса). */
  text: string;
  links: readonly NeuroLink[];
  /** PNG в base64; `null` — скриншот не снят. */
  screenshotBase64: string | null;
  capturedAt: string;
}

export interface NeuroAskInput {
  engine: NeuroEngine;
  prompt: string;
  region: string | null;
  language: string;
  /** Профиль сессии из `browser_sessions` (§13.2). */
  profilePath: string;
  /** Таймаут ожидания ответа. */
  timeoutMs: number;
}

export type NeuroAskResult =
  | { ok: true; snapshot: NeuroSnapshot }
  | { ok: false; status: Exclude<NeuroCheckStatus, "ok">; reason: string };

/**
 * Порт браузерного транспорта. Реализация обязана работать только в
 * browser-lane (§28.28); service-lane её не вызывает.
 */
export interface NeuroTransport {
  readonly id: string;
  ask(input: NeuroAskInput): Promise<NeuroAskResult>;
  /**
   * Лёгкая проверка сессии (§13.2 `neuro_session_health`): открыть точку входа
   * и убедиться, что вход жив. Промпт не отправляется — это не проверка ответа.
   */
  probe?(input: NeuroProbeInput): Promise<NeuroProbeResult>;
}

export interface NeuroProbeInput {
  engine: NeuroEngine;
  profilePath: string;
  timeoutMs: number;
}

export type NeuroProbeResult =
  | { ok: true; finalUrl: string }
  | { ok: false; status: Exclude<NeuroCheckStatus, "ok">; reason: string };

export interface NeuroPromptInput {
  text: string;
  /** Метка интента; попадает в `neuro_prompts.intent_tag`. */
  intentTag?: string | null;
}

export interface NeuroCheckInput {
  engine: NeuroEngine;
  prompt: NeuroPromptInput;
  /** Бренд клиента: ищем в тексте ответа. */
  brand: string;
  /** Домен клиента: ищем в источниках. */
  domain: string;
  /** Отслеживаемые конкуренты (бренды и/или домены). */
  competitors: readonly string[];
  region: string | null;
  language: string;
}

export interface BrandMention {
  count: number;
  /** 1-based позиции вхождений в тексте ответа. */
  positions: number[];
}

export interface NeuroMentions {
  brand: BrandMention;
  domain: BrandMention;
  competitors: Record<string, BrandMention>;
}

export interface NeuroCheckResult {
  engine: NeuroEngine;
  promptText: string;
  status: NeuroCheckStatus;
  /** Причина не-ok статуса; для ok — `null`. */
  reason: string | null;
  answerText: string | null;
  sources: NeuroSource[];
  mentions: NeuroMentions;
  fanoutQueries: string[];
  siteCited: boolean;
  siteSourcePosition: number | null;
  snapshot: NeuroSnapshot | null;
}

export type EngineName = Engine;
