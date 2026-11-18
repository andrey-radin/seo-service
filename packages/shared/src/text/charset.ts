import { decode } from "iconv-lite";

/**
 * Детект кодировки ДО парсинга/метрик (ТЗ §18.1). CP1251/BOM — обязательные кейсы.
 */

export interface DecodedBody {
  text: string;
  charset: string;
  hadBom: boolean;
  /** true, если кодировка определена эвристикой, а не заголовком/meta. */
  assumed: boolean;
}

const CHARSET_ALIASES: Record<string, string> = {
  "utf-8": "utf-8",
  utf8: "utf-8",
  "unicode-1-1-utf-8": "utf-8",
  "windows-1251": "windows-1251",
  cp1251: "windows-1251",
  win1251: "windows-1251",
  "x-cp1251": "windows-1251",
  "koi8-r": "koi8-r",
  koi8r: "koi8-r",
  "iso-8859-5": "iso-8859-5",
  "windows-1252": "windows-1252",
  "us-ascii": "utf-8",
  ascii: "utf-8",
};

export function canonicalCharset(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase().replace(/^["']|["']$/g, "");
  return CHARSET_ALIASES[key] ?? (key.startsWith("utf-16") ? key : null);
}

export function detectBom(buffer: Buffer): { charset: string; bomLength: number } | null {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return { charset: "utf-8", bomLength: 3 };
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return { charset: "utf-16le", bomLength: 2 };
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return { charset: "utf-16be", bomLength: 2 };
  }
  return null;
}

export function charsetFromContentType(contentType: string | null | undefined): string | null {
  if (!contentType) return null;
  const match = /charset\s*=\s*["']?([\w.-]+)/i.exec(contentType);
  return canonicalCharset(match?.[1] ?? null);
}

export function charsetFromMeta(buffer: Buffer): string | null {
  const head = buffer.subarray(0, 8192).toString("latin1");
  const direct = /<meta[^>]+charset\s*=\s*["']?([\w.-]+)/i.exec(head);
  if (direct) return canonicalCharset(direct[1] ?? null);
  const httpEquiv = /<meta[^>]+http-equiv\s*=\s*["']?content-type["']?[^>]*content\s*=\s*["'][^"']*charset=([\w.-]+)/i.exec(
    head,
  );
  return canonicalCharset(httpEquiv?.[1] ?? null);
}

function decodeWith(buffer: Buffer, charset: string): string {
  if (charset === "utf-16be") {
    // iconv-lite поддерживает utf-16be через алиас; BOM уже срезан вызывающей стороной.
    return decode(buffer, "utf16-be");
  }
  return decode(buffer, charset);
}

export function decodeBody(buffer: Buffer, contentType?: string | null): DecodedBody {
  const bom = detectBom(buffer);
  if (bom) {
    const body = buffer.subarray(bom.bomLength);
    return {
      text: decodeWith(body, bom.charset),
      charset: bom.charset,
      hadBom: true,
      assumed: false,
    };
  }

  const fromHeader = charsetFromContentType(contentType);
  const fromMeta = fromHeader ? null : charsetFromMeta(buffer);
  const declared = fromHeader ?? fromMeta;

  if (declared) {
    const text = decodeWith(buffer, declared);
    if (declared === "utf-8" && text.includes("\uFFFD")) {
      // Битый UTF-8 при заявленном utf-8 — типичная CP1251-страница.
      return { text: decodeWith(buffer, "windows-1251"), charset: "windows-1251", hadBom: false, assumed: true };
    }
    return { text, charset: declared, hadBom: false, assumed: false };
  }

  const utf8 = buffer.toString("utf8");
  if (!utf8.includes("\uFFFD")) {
    return { text: utf8, charset: "utf-8", hadBom: false, assumed: true };
  }
  return { text: decodeWith(buffer, "windows-1251"), charset: "windows-1251", hadBom: false, assumed: true };
}

/** Нормализация текста для метрик: ё→е, пробелы, неразрывные пробелы. */
export function normalizeText(text: string): string {
  return text
    .replace(/\u00A0/g, " ")
    .replace(/ё/g, "е")
    .replace(/Ё/g, "Е")
    .replace(/[ \t]+/g, " ")
    .trim();
}
