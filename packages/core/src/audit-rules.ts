/**
 * Методические пороговые значения аудита «SEO-center».
 * Порт донорского .opencode/rules/audit-rules.json (seo-center, SHA 459da797..).
 * См. THIRD_PARTY_NOTICES.md.
 *
 * Используется правилами (packages/core/src/rules) как thresholds и для
 * GEO/AEO-проверок; данные не симулируются (§28).
 */

export interface AuditRules {
  meta: {
    titleMin: number;
    titleMax: number;
    descMin: number;
    descMax: number;
  };
  canonical: {
    ignoreQueryParams: string[];
    stripTrailingSlash: boolean;
    duplicateRequiresNoSelfCanonical: boolean;
  };
  robots: {
    requiredDirective: string;
  };
  jsonld: {
    allowedJsonldTypes: string[];
    requiredContentFields: string[];
  };
  geoAeo: {
    aiCrawlers: string[];
    requiredJsonldTypes: string[];
    requiredOpengraph: string[];
    requiredHttps: boolean;
    requiredLlmsTxt: boolean;
    maxUrlDepth: number;
  };
}

export const AUDIT_RULES: AuditRules = {
  meta: { titleMin: 50, titleMax: 100, descMin: 170, descMax: 250 },
  canonical: {
    ignoreQueryParams: ["PAGEN_1", "PAGEN_2", "PAGEN", "page", "PAGEN_3", "PAGEN_4"],
    stripTrailingSlash: true,
    duplicateRequiresNoSelfCanonical: true,
  },
  robots: { requiredDirective: "Disallow: /*?" },
  jsonld: {
    allowedJsonldTypes: ["Article", "NewsArticle", "BlogPosting", "Movie", "Review", "Recipe", "QAPage"],
    requiredContentFields: ["@id", "headline", "text"],
  },
  geoAeo: {
    aiCrawlers: [
      "GPTBot",
      "Google-Extended",
      "ClaudeBot",
      "PerplexityBot",
      "anthropic-ai",
      "cohere-ai",
      "AI2",
      "facebookexternalhit",
      "twitterbot",
    ],
    requiredJsonldTypes: [
      "Article",
      "NewsArticle",
      "BlogPosting",
      "Organization",
      "LocalBusiness",
      "BreadcrumbList",
      "FAQPage",
      "Product",
    ],
    requiredOpengraph: ["og:title", "og:description", "og:image", "og:url", "og:type"],
    requiredHttps: true,
    requiredLlmsTxt: true,
    maxUrlDepth: 4,
  },
};
