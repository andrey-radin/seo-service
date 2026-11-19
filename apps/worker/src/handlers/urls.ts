/**
 * Общая нормализация списка URL для батчевых инструментов (seo_tags, tech_checks):
 * fragment срезается, допустимы только http(s), дубли убираются, лимит соблюдается.
 */
export const DEFAULT_MAX_URLS = 1_000;

export function uniqueUrls(urls: readonly string[], limit = DEFAULT_MAX_URLS): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of urls) {
    if (result.length >= limit) break;
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") continue;
    url.hash = "";
    const href = url.toString();
    if (seen.has(href)) continue;
    seen.add(href);
    result.push(href);
  }
  return result;
}
