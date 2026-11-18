import type { Severity } from "@seo/shared";
import type { PageFacts } from "../helpers/page";
import type { RuleFinding } from "../helpers/rule-finding";

/** Контракт правила §17.22: метаданные + чистая функция оценки. */

export interface RuleParams {
  minPixels?: number;
  maxPixels?: number;
  minChars?: number;
  maxChars?: number;
}

export interface RuleContext {
  /** Сколько страниц crawlable в прогоне (для coverage в скоре). */
  crawlablePages: number;
  /** Медианы ТОП, если доступны (T2). */
  serpMedians?: Record<string, number>;
  thresholds: Readonly<Record<string, number>>;
}

export interface RuleDefinition {
  id: string;
  implVersion: string;
  severity: Severity;
  impact: number;
  effort: number;
  /** Явно объявленные shared/helpers-модули, влияющие на поведение. */
  deps: readonly string[];
  params: RuleParams;
  evaluate: (page: PageFacts, ctx: RuleContext) => RuleFinding[];
}

export type { RuleFinding };
