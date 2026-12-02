/**
 * @seo/integrations — внешние интеграции (PSI, GSC, Вебмастер, Метрика, Wordstat, LanguageTool).
 *
 * Порты донорского lib/integrations.ts (seo-center, SHA 459da797..).
 * См. THIRD_PARTY_NOTICES.md. Все outbound идут через fetchImpl (SSRF-контроль);
 * платные data-API и симуляция данных запрещены (§28).
 */

export * from "./http";
export * from "./ct-logs";
export * from "./domain-facts";
export * from "./google";
export * from "./indexing";
export * from "./yandex-cloud";
export * from "./github-pr";
export * from "./languagetool";
