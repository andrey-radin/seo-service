import { htmlToText, sanitizeHtml, textToHtml, type SanitizeCount } from "@seo/core";
import { JobError } from "@seo/shared";

/**
 * F-T2-13 «Визуальный HTML-редактор» (§15).
 *
 * Инструмент принимает HTML (в том числе вставку из Word) или чистый текст и
 * отдаёт очищенную разметку по whitelist. Сеть не нужна, кредитов не тратит,
 * поэтому результат — только `manifest.htmlEditor`: БД-таблицы под «патч»
 * §5.2 не предусматривает.
 *
 * Текст и HTML разведены явно: если пользователь вставил текст, мы не пытаемся
 * угадать в нём теги — экранируем и разбиваем на абзацы. Иначе `<b>` из текста
 * молча стал бы разметкой.
 */

export const HTML_EDITOR_LIMITS = {
  maxInputBytes: 5 * 1024 * 1024,
} as const;

export interface HtmlEditorReport {
  projectId: string | null;
  url: string | null;
  generatedAt: string;
  mode: "html" | "text";
  inputBytes: number;
  outputBytes: number;
  changed: boolean;
  removedTags: SanitizeCount[];
  removedAttributes: SanitizeCount[];
  blockedUrls: string[];
  notes: string[];
  /** Очищенный HTML: то, что редактор отдаёт наружу. */
  html: string;
  textChars: number;
}

function payloadText(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key];
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function parseUrl(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw !== "string") {
    throw new JobError("validation", "html_editor: payload.url должен быть строкой");
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new JobError("validation", "html_editor: payload.url некорректен");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new JobError("validation", "html_editor: payload.url должен быть http(s)");
  }
  return raw;
}

export function buildHtmlEditorReport(
  payload: Record<string, unknown>,
  now: () => Date = () => new Date(),
): HtmlEditorReport {
  const html = payloadText(payload, "html");
  const text = payloadText(payload, "text");
  if (html !== null && text !== null) {
    throw new JobError("validation", "html_editor: передайте что-то одно — html или text");
  }
  if (html === null && text === null) {
    throw new JobError("validation", "html_editor: нужен payload.html или payload.text");
  }

  const source = html ?? text ?? "";
  if (Buffer.byteLength(source, "utf8") > HTML_EDITOR_LIMITS.maxInputBytes) {
    throw new JobError(
      "validation",
      `html_editor: вход больше ${HTML_EDITOR_LIMITS.maxInputBytes} байт`,
    );
  }

  const projectRaw = payload.projectId;
  const projectId =
    typeof projectRaw === "string" && projectRaw.length > 0 ? projectRaw : null;
  const url = parseUrl(payload.url);

  const mode: "html" | "text" = html !== null ? "html" : "text";
  const result = sanitizeHtml(html ?? textToHtml(source));
  const notes = [...result.notes];
  if (mode === "text") {
    notes.push("вход — текст: разметка экранирована, пустая строка стала абзацем");
  }
  if (!result.changed && mode === "html") {
    notes.push("разметка уже соответствовала whitelist — изменений нет");
  }

  return {
    projectId,
    url,
    generatedAt: now().toISOString(),
    mode,
    inputBytes: Buffer.byteLength(source, "utf8"),
    outputBytes: Buffer.byteLength(result.html, "utf8"),
    changed: result.changed,
    removedTags: result.removedTags,
    removedAttributes: result.removedAttributes,
    blockedUrls: result.blockedUrls,
    notes,
    html: result.html,
    textChars: htmlToText(result.html).length,
  };
}
