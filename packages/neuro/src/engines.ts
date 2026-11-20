import type { NeuroEngine } from "./types";

/**
 * §13.1: точки входа и признаки разметки по движкам.
 *
 * Селекторы — «spike»-данные: движки меняют вёрстку. Их состояние проверяет
 * `parser_canary`/`neuro_session_health` (F-T2-19), а не догадки в рантайме.
 * Если селектор не найден, транспорт отдаёт `unavailable`, а не пустой ответ.
 */

export const NEURO_PROFILE_VERSION = "1.0.0";

export interface NeuroEngineProfile {
  engine: NeuroEngine;
  labelRu: string;
  /** Точка входа; `{query}` подставляется с encodeURIComponent. */
  entryUrlTemplate: string;
  /** Поле ввода промпта; `null` — промпт уходит в URL (поиск). */
  promptSelector: string | null;
  /** Кнопка отправки; `null` — Enter. */
  submitSelector: string | null;
  /** Контейнер ответа. */
  answerSelector: string;
  /** §13.1: логин обязателен. */
  requiresLogin: boolean;
  /** Собственные/служебные домены движка: это не цитаты. */
  ownDomains: readonly string[];
  /** Подстроки, означающие login-wall. */
  loginMarkers: readonly string[];
  /** Подстроки, означающие капчу. */
  captchaMarkers: readonly string[];
  /** Маркеры блока «источники» для experimental fan-out/цитат. */
  sourceHints: readonly string[];
}

const LOGIN_MARKERS = [
  "войти",
  "вход",
  "sign in",
  "log in",
  "login",
  "continue with google",
  "войдите в аккаунт",
] as const;

const CAPTCHA_MARKERS = [
  "подтвердите, что вы не робот",
  "я не робот",
  "i'm not a robot",
  "unusual traffic",
  "verify you are human",
  "проверка безопасности",
] as const;

export const NEURO_PROFILES: Readonly<Record<NeuroEngine, NeuroEngineProfile>> = {
  yandex: {
    engine: "yandex",
    labelRu: "Яндекс Нейро",
    entryUrlTemplate: "https://yandex.ru/search/?text={query}",
    promptSelector: null,
    submitSelector: null,
    answerSelector: "[class*='Neuro'], .LLMResponse",
    requiresLogin: false,
    ownDomains: ["yandex.ru", "yandex.net", "ya.ru", "yandex.com"],
    loginMarkers: LOGIN_MARKERS,
    captchaMarkers: CAPTCHA_MARKERS,
    sourceHints: ["источники", "ссылки", "sources"],
  },
  google: {
    engine: "google",
    labelRu: "Google AI Overview",
    entryUrlTemplate: "https://www.google.com/search?q={query}&hl=ru",
    promptSelector: null,
    submitSelector: null,
    answerSelector: "[data-attrid*='AIOverview'], .xpc",
    requiresLogin: false,
    ownDomains: ["google.com", "google.ru", "googleusercontent.com", "gstatic.com"],
    loginMarkers: LOGIN_MARKERS,
    captchaMarkers: CAPTCHA_MARKERS,
    sourceHints: ["sources", "источники"],
  },
  chatgpt: {
    engine: "chatgpt",
    labelRu: "ChatGPT",
    entryUrlTemplate: "https://chatgpt.com/",
    promptSelector: "#prompt-textarea",
    submitSelector: "[data-testid='send-button']",
    answerSelector: "[data-message-author-role='assistant']",
    requiresLogin: true,
    ownDomains: ["chatgpt.com", "openai.com", "oaistatic.com", "oaiusercontent.com"],
    loginMarkers: LOGIN_MARKERS,
    captchaMarkers: CAPTCHA_MARKERS,
    sourceHints: ["sources", "источники", "citations"],
  },
  perplexity: {
    engine: "perplexity",
    labelRu: "Perplexity",
    entryUrlTemplate: "https://www.perplexity.ai/",
    promptSelector: "textarea",
    submitSelector: "[aria-label*='Submit'], button[type='submit']",
    answerSelector: "[class*='prose']",
    requiresLogin: false,
    ownDomains: ["perplexity.ai", "ppl-ai-file-upload.s3.amazonaws.com"],
    loginMarkers: LOGIN_MARKERS,
    captchaMarkers: CAPTCHA_MARKERS,
    sourceHints: ["sources", "источники", "citations"],
  },
  deepseek: {
    engine: "deepseek",
    labelRu: "DeepSeek",
    entryUrlTemplate: "https://chat.deepseek.com/",
    promptSelector: "textarea",
    submitSelector: "div[role='button'][aria-disabled='false']",
    answerSelector: ".ds-markdown",
    requiresLogin: true,
    ownDomains: ["deepseek.com", "chat.deepseek.com"],
    loginMarkers: LOGIN_MARKERS,
    captchaMarkers: CAPTCHA_MARKERS,
    sourceHints: ["sources", "источники", "citations"],
  },
  qwen: {
    engine: "qwen",
    labelRu: "Qwen",
    entryUrlTemplate: "https://chat.qwen.ai/",
    promptSelector: "textarea",
    submitSelector: "button[type='submit']",
    answerSelector: ".markdown-content, [class*='markdown']",
    requiresLogin: true,
    ownDomains: ["qwen.ai", "alibabacloud.com", "aliyun.com"],
    loginMarkers: LOGIN_MARKERS,
    captchaMarkers: CAPTCHA_MARKERS,
    sourceHints: ["sources", "источники", "citations"],
  },
};

export function profileFor(engine: NeuroEngine): NeuroEngineProfile {
  return NEURO_PROFILES[engine];
}

export function entryUrl(engine: NeuroEngine, query: string): string {
  return profileFor(engine).entryUrlTemplate.replace("{query}", encodeURIComponent(query));
}

/** Проверка, что строка похожа на промпт (не пустая, не гигантская). */
export function isUsablePrompt(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length >= 3 && trimmed.length <= 500;
}
