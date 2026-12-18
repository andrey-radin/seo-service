/**
 * Доменная логика переехала в `@seo/neuro` (её использует и web-API идей
 * промптов, которому недоступны обработчики воркера). Файл сохранён как
 * стабильный путь импорта для обработчика и тестов.
 */
export {
  PROMPT_RESEARCH_LIMITS,
  buildPromptResearch,
  buildPromptResearchCsv,
  classifyPromptIntent,
  frequencyByPhrase,
  topicOf,
} from "@seo/neuro";
export type {
  PromptFrequencyRow,
  PromptIntent,
  PromptPhraseRow,
  PromptResearchCluster,
  PromptResearchOptions,
  PromptResearchPrompt,
  PromptResearchReport,
} from "@seo/neuro";
