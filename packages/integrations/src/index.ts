/**
 * @seo/integrations — внешние интеграции (PSI, GSC, Вебмастер, Метрика, Wordstat, LanguageTool).
 *
 * Все outbound идут через fetchImpl (SSRF-контроль);
 * платные data-API и симуляция данных запрещены (§28).
 */

export * from "./http";
export * from "./ct-logs";
export * from "./domain-facts";
export * from "./google";
export * from "./google-oauth";
export * from "./indexing";
export * from "./yandex-cloud";
export * from "./yandex-direct";
export * from "./github-pr";
export * from "./languagetool";
