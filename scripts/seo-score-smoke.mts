import { extractPageFacts } from '../packages/core/src/helpers/page';
import { RULES, RULES_BY_ID } from '../packages/core/src/rules/index';
import { computeSeoScore } from '../packages/core/src/scoring/seo-score';

const rule = RULES_BY_ID.get('noindex_present')!;
function evaluate(path: string, robots?: string) {
  const meta = robots ? `<meta name="robots" content="${robots}">` : '';
  const url = `https://example.org/${path}`;
  const page = extractPageFacts(`<html><head>${meta}</head></html>`, url);
  const results = rule.evaluate(page, {
    crawlablePages: 10,
    thresholds: { titleMaxPx: 580, titleMinPx: 200, descriptionMaxPx: 990, descriptionMinPx: 400 },
  });
  if (results.some(item => item.url !== url || item.severity !== 'critical' || item.ruleId !== rule.id)) {
    throw new Error(`Unexpected finding for ${url}`);
  }
  return results;
}

const findings = Array.from({ length: 10 }, (_, index) => {
  const results = evaluate(String(index), 'NOINDEX, follow');
  if (results.length !== 1) throw new Error(`Expected one finding on page ${index}`);
  return results[0]!;
});
const indexed = evaluate('indexed', 'index, follow').length;
const absent = evaluate('absent').length;
const lookalike = evaluate('lookalike', 'x-noindex-test, follow').length;
console.log(`critical=${findings.length} indexed=${indexed} absent=${absent} lookalike=${lookalike}`);
if (indexed || absent || lookalike) throw new Error('False positive on an indexable page');
const { value, breakdown } = computeSeoScore({ crawlablePages: 10, findings, rules: RULES });
console.log(`noindex_present penalty=${breakdown.totalPenalty} score=${value}`);
if (breakdown.totalPenalty !== 30 || value !== 70) process.exitCode = 1;
