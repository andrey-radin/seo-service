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
  /** «Домашняя» страница движка для прогрева сессии (без запроса). */
  homeUrl: string;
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
    homeUrl: "https://yandex.ru/",
    promptSelector: null,
    submitSelector: null,
    // Yandex Neuro («Futuris») — живой DOM 2026-12-05: ответ в .FuturisMarkdown.
    answerSelector: ".FuturisMarkdown, [class*='Neuro'], .LLMResponse",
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
    homeUrl: "https://www.google.com/",
    promptSelector: null,
    submitSelector: null,
    // AI Overview: контейнер с label «Обзор от ИИ» — .CKgc1d (живой DOM
    // 2026-12-05; классы _4M8… обфусцированы на сессию, .xpc оставлен legacy).
    answerSelector: ".CKgc1d, [data-attrid*='AIOverview'], .xpc",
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
    homeUrl: "https://chatgpt.com/",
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
    homeUrl: "https://www.perplexity.ai/",
    promptSelector: "textarea, [contenteditable='true']",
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
    homeUrl: "https://chat.deepseek.com/",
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
    homeUrl: "https://chat.qwen.ai/",
    promptSelector: "textarea",
    submitSelector: "button[type='submit']",
    answerSelector: ".markdown-content, [class*='markdown']",
    requiresLogin: true,
    ownDomains: ["qwen.ai", "alibabacloud.com", "aliyun.com"],
    loginMarkers: LOGIN_MARKERS,
    captchaMarkers: CAPTCHA_MARKERS,
    sourceHints: ["sources", "источники", "citations"],
  },
  // --- Патч v3.8.1 §7.1: движение к 9 движкам AI Monitor ---
  alisa: {
    engine: "alisa",
    labelRu: "Алиса AI",
    entryUrlTemplate: "https://alice.yandex.ru/",
    homeUrl: "https://alice.yandex.ru/",
    promptSelector: "textarea, [contenteditable='true']",
    submitSelector: "button[type='submit'], [class*='submit']",
    answerSelector: ".FuturisMarkdown, .MessageBubble-Container, [class*='answer'], [class*='message']",
    requiresLogin: true,
    ownDomains: ["alice.yandex.ru", "yandex.ru", "ya.ru", "yandex.net"],
    loginMarkers: [...LOGIN_MARKERS, "Яндекс ID", "passport.yandex"],
    captchaMarkers: [...CAPTCHA_MARKERS, "SmartCaptcha"],
    sourceHints: ["источники", "ссылки"],
  },
  gemini: {
    engine: "gemini",
    labelRu: "Gemini",
    entryUrlTemplate: "https://gemini.google.com/",
    homeUrl: "https://gemini.google.com/",
    // rich-textarea — custom element, не fillable: целимся во внутренний
    // contenteditable (проверено живым прогоном 2026-12-05).
    promptSelector: "rich-textarea [contenteditable='true'], textarea, [contenteditable='true']",
    submitSelector:
      "button[aria-label*='Send'], button[aria-label*='Отправ'], button.send-button, [class*='send-button'] button",
    answerSelector:
      "model-response, [class*='response-container'], .markdown, message-content, [class*='response']",
    requiresLogin: true,
    ownDomains: ["gemini.google.com", "google.com", "googleusercontent.com", "gstatic.com"],
    loginMarkers: [...LOGIN_MARKERS, "sign in to google"],
    captchaMarkers: CAPTCHA_MARKERS,
    sourceHints: ["sources", "источники", "supporting content"],
  },
  claude: {
    engine: "claude",
    labelRu: "Claude",
    entryUrlTemplate: "https://claude.ai/new",
    homeUrl: "https://claude.ai/",
    promptSelector: "div[contenteditable='true'], textarea",
    submitSelector: "button[aria-label*='Send'], button[aria-label*='Отправить']",
    answerSelector: "[class*='assistant'], .font-claude-message",
    requiresLogin: true,
    ownDomains: ["claude.ai", "anthropic.com"],
    loginMarkers: [...LOGIN_MARKERS, "log in to claude", "anthropic"],
    captchaMarkers: CAPTCHA_MARKERS,
    sourceHints: ["sources", "citations", "источники"],
  },
  gigachat: {
    engine: "gigachat",
    labelRu: "GigaChat",
    entryUrlTemplate: "https://gigachat.devices.sberbank.ru/",
    homeUrl: "https://gigachat.devices.sberbank.ru/",
    promptSelector: "textarea, [contenteditable='true']",
    submitSelector: "button[type='submit'], [class*='send']",
    answerSelector: "[class*='message'], [class*='answer']",
    requiresLogin: true,
    ownDomains: ["gigachat.devices.sberbank.ru", "sberbank.ru", "sber.ru", "saluteai.ru"],
    loginMarkers: [...LOGIN_MARKERS, "Сбер ID", "Sber ID", "вход по Сбер ID"],
    captchaMarkers: [...CAPTCHA_MARKERS, "SmartCaptcha"],
    sourceHints: ["источники", "ссылки"],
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
  if (trimmed.length < 3 || trimmed.length > 500) return false;
  // Битая кодировка (кириллица через CP1251→?) превращает текст в «?????» —
  // такой промпт нельзя ни проверить, ни сравнить. Доля '?' среди непробельных
  // символов >50% — это мусор, а не вопрос (один '?' в конце фразы — норма).
  const nonSpace = trimmed.replace(/\s+/g, "");
  const questionMarks = (nonSpace.match(/\?/g) ?? []).length;
  return questionMarks / nonSpace.length <= 0.5;
}
