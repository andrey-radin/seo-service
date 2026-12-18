import { apiJson, type FetchLike, type HttpOutcome } from "./http";

/**
 * LanguageTool (F-T3-05 «Прочее»): проверка орфографии, грамматики и стиля.
 *
 * В отличие от Яндекс.Спеллера (`speller_check`, только орфография и только
 * ru/en) LanguageTool даёт тип проблемы, правило и контекст, поэтому им можно
 * проверять стиль сгенерированного контента. Работает с публичным API или с
 * self-hosted экземпляром (`baseUrl`) — второй вариант нужен, когда публичный
 * `api.languagetool.org` недоступен из сети оператора: ответ всегда берётся из
 * реального HTTP-запроса, при недоступности источника возвращаем провал, а не
 * пустой список (§28).
 *
 * Формат ответа — документированный JSON LanguageTool: поле `matches`, где
 * `offset`/`length` задают позицию в переданном тексте, а `context.text` —
 * окружающий фрагмент.
 */

export const LANGUAGETOOL_DEFAULT_BASE_URL = "https://api.languagetool.org/v2";

/** Публичный API ограничивает запрос ~20 КиБ текста. */
export const LANGUAGETOOL_PUBLIC_MAX_BYTES = 20_000;

export type LanguageToolIssueKind =
  | "orthography"
  | "grammar"
  | "style"
  | "punctuation"
  | "typography"
  | "other";

export interface LanguageToolMatch {
  /** Смещение от начала переданного текста. */
  offset: number;
  length: number;
  /** Проверяемый фрагмент (срез текста по offset/length). */
  text: string;
  message: string;
  shortMessage: string;
  /** Контекст из ответа источника (обрезается по лимиту). */
  context: string;
  replacements: string[];
  ruleId: string;
  category: string;
  kind: LanguageToolIssueKind;
}

export interface LanguageToolCheckResult {
  matches: LanguageToolMatch[];
  language: { name: string; code: string } | null;
  /** Сколько байт текста реально ушло в запрос. */
  requestBytes: number;
}

export interface LanguageToolCheckInput {
  text: string;
  /** Код языка: `ru`, `en`, `de` … (по умолчанию `ru`). */
  lang?: string;
  /** `picky` включает стилистические и «непереводимые» правила. */
  level?: "default" | "picky";
  /** База API (self-hosted). По умолчанию публичный LanguageTool. */
  baseUrl?: string | null;
  /** Ключ премиум-аккаунта (для self-hosted не нужен). */
  apiKey?: string | null;
  username?: string | null;
  /** Отключить правила списком id. */
  disabledRules?: readonly string[];
  /** Включить только эти категории (например `["TYPOS","GRAMMAR"]`). */
  enabledCategories?: readonly string[];
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

const MAX_CONTEXT = 300;
const MAX_MESSAGE = 500;

/** URL эндпоинта проверки: к базе добавляем `/check`, если он ещё не указан. */
/** Код языка для API: «ru» → «ru-RU», «en» → «en-US», остальные пробрасываем. */
export function normalizeLanguageCode(lang: string): string {
  const code = lang.trim();
  if (/^[a-z]{2}$/i.test(code)) {
    const lower = code.toLowerCase();
    if (lower === "en") return "en-US";
    return `${lower}-${lower.toUpperCase()}`;
  }
  return code;
}

export function resolveLanguageToolCheckUrl(baseUrl?: string | null): string {
  const raw = (baseUrl ?? "").trim().replace(/\/+$/, "");
  const base = raw.length > 0 ? raw : LANGUAGETOOL_DEFAULT_BASE_URL;
  return base.endsWith("/check") ? base : `${base}/check`;
}

/** Тип проблемы по категории и issueType правила LanguageTool. */
export function languageToolIssueKind(
  categoryId: string,
  issueType: string,
): LanguageToolIssueKind {
  const category = categoryId.toUpperCase();
  const issue = issueType.toLowerCase();
  if (category === "TYPOS" || category === "SPELLER" || issue === "misspelling" || issue === "typo") {
    return "orthography";
  }
  if (category === "GRAMMAR" || category === "GRAMMAR_PUNCTUATION" || issue === "grammar") {
    return "grammar";
  }
  if (category === "PUNCTUATION" || issue === "punctuation") return "punctuation";
  if (category === "TYPOGRAPHY" || issue === "typographical") return "typography";
  if (
    category === "STYLE" ||
    category === "REDUNDANCY" ||
    category === "CONFUSED_WORDS" ||
    category === "CASUALTY" ||
    issue === "style" ||
    issue === "redundancy" ||
    issue === "ambiguity" ||
    issue === "inaccessible" ||
    issue === "nonconformance"
  ) {
    return "style";
  }
  return "other";
}

interface RawMatch {
  message?: unknown;
  shortMessage?: unknown;
  offset?: unknown;
  length?: unknown;
  replacements?: unknown;
  context?: unknown;
  sentence?: unknown;
  rule?: unknown;
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function int(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;
}

function rawRule(rule: unknown): { id: string; category: string; issueType: string } {
  if (typeof rule !== "object" || rule === null) return { id: "", category: "", issueType: "" };
  const entry = rule as { id?: unknown; category?: unknown; issueType?: unknown };
  const category = entry.category;
  const categoryId =
    typeof category === "object" && category !== null
      ? str((category as { id?: unknown }).id)
      : str(category);
  return { id: str(entry.id), category: categoryId, issueType: str(entry.issueType) };
}

function parseMatches(json: unknown, text: string): LanguageToolMatch[] {
  const matches = (json as { matches?: unknown })?.matches;
  if (!Array.isArray(matches)) return [];
  return matches
    .filter((entry): entry is RawMatch => typeof entry === "object" && entry !== null)
    .map((entry): LanguageToolMatch => {
      const offset = int(entry.offset);
      const length = int(entry.length);
      const rule = rawRule(entry.rule);
      const contextSource =
        typeof entry.context === "object" && entry.context !== null
          ? str((entry.context as { text?: unknown }).text)
          : "";
      return {
        offset,
        length,
        text: text.slice(offset, offset + length),
        message: str(entry.message).slice(0, MAX_MESSAGE),
        shortMessage: str(entry.shortMessage).slice(0, MAX_MESSAGE),
        context: contextSource.slice(0, MAX_CONTEXT),
        replacements: Array.isArray(entry.replacements)
          ? entry.replacements
              .map((item) =>
                typeof item === "object" && item !== null ? str((item as { value?: unknown }).value) : "",
              )
              .filter((value) => value.length > 0)
              .slice(0, 5)
          : [],
        ruleId: rule.id,
        category: rule.category,
        kind: languageToolIssueKind(rule.category, rule.issueType),
      };
    });
}

/**
 * Один запрос `/check`. Пустой текст не отправляем: это не «чистый текст»,
 * а отсутствие данных для проверки — решение остаётся за вызывающим.
 */
export async function languageToolCheck(
  input: LanguageToolCheckInput,
): Promise<HttpOutcome<LanguageToolCheckResult>> {
  const text = input.text ?? "";
  if (text.trim().length === 0) {
    return {
      ok: true,
      json: { matches: [], language: null, requestBytes: 0 },
    };
  }

  const lang = normalizeLanguageCode((input.lang ?? "ru").trim() || "ru");
  // LanguageTool API ждёт параметр `language` в формате xx-XX (не `lang`).
  const body = new URLSearchParams({ text, language: lang, enableTextLevelIssues: "true" });
  if (input.level === "picky") body.set("level", "picky");
  if (input.apiKey) body.set("apiSecret", input.apiKey);
  if (input.username) body.set("username", input.username);
  if (input.disabledRules && input.disabledRules.length > 0) {
    body.set("disabled", input.disabledRules.join(","));
  }
  if (input.enabledCategories && input.enabledCategories.length > 0) {
    body.set("enabledCategories", input.enabledCategories.join(","));
  }

  const url = resolveLanguageToolCheckUrl(input.baseUrl ?? null);
  const outcome = await apiJson<unknown>(
    input.fetchImpl,
    url,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "User-Agent": "SeoCenterBot/1.0 (LanguageTool check)",
      },
      body: body.toString(),
    },
    input.timeoutMs,
  );
  if (!outcome.ok) return outcome;

  const payload = outcome.json;
  if (typeof payload !== "object" || payload === null || !Array.isArray((payload as { matches?: unknown }).matches)) {
    return { ok: false, error: "LanguageTool: в ответе нет массива matches" };
  }

  const language = (payload as { language?: unknown }).language;
  return {
    ok: true,
    json: {
      matches: parseMatches(payload, text),
      language:
        typeof language === "object" && language !== null
          ? {
              name: str((language as { name?: unknown }).name),
              code: str((language as { code?: unknown }).code),
            }
          : null,
      requestBytes: Buffer.byteLength(text, "utf8"),
    },
  };
}
