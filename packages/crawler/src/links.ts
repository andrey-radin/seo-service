/**
 * Извлечение ссылок из HTML для обхода (§11.2). Лёгкий regex-проход, чтобы
 * транспорт не зависел от парсера фактов @seo/core: краулеру нужны только href.
 */

const SKIPPED_PREFIXES = ["#", "mailto:", "tel:", "javascript:", "data:", "ftp:", "file:"];

export function extractLinks(html: string, baseUrl: string): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  const pattern = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;

  for (const match of html.matchAll(pattern)) {
    const href = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (!href) continue;
    const lower = href.toLowerCase();
    if (SKIPPED_PREFIXES.some((prefix) => lower.startsWith(prefix))) continue;

    let resolved: URL;
    try {
      resolved = new URL(href, baseUrl);
    } catch {
      continue;
    }
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") continue;
    resolved.hash = "";

    const value = resolved.toString();
    if (seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }

  return result;
}
