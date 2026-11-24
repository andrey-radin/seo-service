import { canonicalMissing } from "./canonical-missing";
import { descriptionLength } from "./description-length";
import { descriptionMissing } from "./description-missing";
import { h1Missing } from "./h1-missing";
import { h1Multiple } from "./h1-multiple";
import { httpStatusError } from "./http-status-error";
import { httpsMissing } from "./https-missing";
import { imgAltMissing } from "./img-alt-missing";
import { noindexPresent } from "./noindex-present";
import { schemaInvalidJson } from "./schema-invalid-jsonld";
import { schemaMissing } from "./schema-missing";
import { schemaMissingProperties } from "./schema-missing-properties";
import { thinContent } from "./thin-content";
import { titleLength } from "./title-length";
import { titleMissing } from "./title-missing";
import type { RuleDefinition } from "./types";

/**
 * Реестр правил (§17.22): одно правило = один модуль `rules/<id>.ts`.
 * Порядок в массиве детерминирован по id — от него зависит rules-manifest.
 */
export const RULES: readonly RuleDefinition[] = [
  canonicalMissing,
  descriptionLength,
  descriptionMissing,
  h1Missing,
  h1Multiple,
  httpStatusError,
  httpsMissing,
  imgAltMissing,
  noindexPresent,
  schemaInvalidJson,
  schemaMissing,
  schemaMissingProperties,
  thinContent,
  titleLength,
  titleMissing,
].sort((a, b) => a.id.localeCompare(b.id));

export const RULES_BY_ID: ReadonlyMap<string, RuleDefinition> = new Map(
  RULES.map((rule) => [rule.id, rule]),
);

export {
  canonicalMissing,
  descriptionLength,
  descriptionMissing,
  h1Missing,
  h1Multiple,
  httpStatusError,
  httpsMissing,
  imgAltMissing,
  noindexPresent,
  schemaInvalidJson,
  schemaMissing,
  schemaMissingProperties,
  thinContent,
  titleLength,
  titleMissing,
};

export type { RuleContext, RuleDefinition, RuleFinding, RuleParams } from "./types";
