import type { ContentArticle } from "./contracts";
import { articlePlainText } from "./duplicates";

/**
 * Оценка пригодности статьи к цитированию в ИИ-ответах (GEO/AEO), 0–100.
 * Детерминированные правила без LLM: каждая статья получает балл и список
 * конкретных улучшений. Не является блокирующим гейтом — это совет редактору.
 */

export const GEO_CITABILITY_VERSION = "geo-citability.v1";

export interface GeoCitabilitySignal {
  points: number;
  max: number;
  detail: string;
}

export interface GeoCitabilityResult {
  score: number;
  breakdown: Record<string, GeoCitabilitySignal>;
  hints: string[];
  evaluatorVersion: string;
  checkedAt: string;
}

function wordCount(text: string): number {
  return text.split(/\s+/u).filter(Boolean).length;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function scoreGeoCitability(
  article: ContentArticle,
  options: { lastmod?: string | null; checkedAt?: Date } = {},
): GeoCitabilityResult {
  const breakdown: Record<string, GeoCitabilitySignal> = {};
  const hints: string[] = [];

  // 1. Ответ-first: intro самодостаточен и читается как готовый ответ (20)
  const introWords = wordCount(article.intro);
  let introPoints = 0;
  if (introWords >= 30 && introWords <= 350) introPoints = 20;
  else if (introWords >= 15 && introWords <= 500) introPoints = 10;
  breakdown.intro_answer = {
    points: introPoints,
    max: 20,
    detail: `intro ${introWords} слов`,
  };
  if (introPoints < 20) {
    hints.push("Расширьте вводный абзац до 30–60 слов прямого ответа на вопрос статьи — ИИ цитирует самодостаточные формулировки.");
  }

  // 2. Структура: 3–8 разделов с заголовками H2/H3 (20)
  const sectionCount = article.sections.length;
  const h3Count = article.sections.filter((section) => section.level === 3).length;
  let structurePoints = 0;
  if (sectionCount >= 3 && sectionCount <= 8) structurePoints = 20;
  else if (sectionCount <= 12) structurePoints = 15;
  else if (sectionCount > 0) structurePoints = 10;
  breakdown.structure = {
    points: structurePoints,
    max: 20,
    detail: `${sectionCount} разделов, H3: ${h3Count}`,
  };
  if (sectionCount > 8) {
    hints.push("Сократите число разделов до 8 или сгруппируйте близкие темы — длинные простыни хуже цитируются.");
  }

  // 3. Цитируемые блоки: маркированные списки + FAQ (20)
  const bulletSections = article.sections.filter((section) => section.bullets.length > 0).length;
  const bulletItems = article.sections.reduce((total, section) => total + section.bullets.length, 0);
  const faqItems = article.faq.length;
  const citableUnits = bulletSections + faqItems;
  const citablePoints = clamp(citableUnits * 5 + Math.min(bulletItems, 10), 0, 20);
  breakdown.citable_blocks = {
    points: citablePoints,
    max: 20,
    detail: `${bulletSections} списков, ${bulletItems} пунктов, FAQ: ${faqItems}`,
  };
  if (faqItems === 0) {
    hints.push("Добавьте блок FAQ (3–5 вопросов-ответов) — это самый цитируемый формат для ИИ.");
  }
  if (bulletSections === 0) {
    hints.push("Добавьте маркированные списки с краткими фактами — движки цитируют их как готовые фрагменты.");
  }

  // 4. Цитаты источников (15)
  const citationCount = article.citations.length;
  const citationPoints = citationCount === 0 ? 0 : citationCount === 1 ? 7 : citationCount === 2 ? 11 : 15;
  breakdown.citations = {
    points: citationPoints,
    max: 15,
    detail: `${citationCount} цитат источников`,
  };
  if (citationCount === 0) {
    hints.push("Привяжите утверждения к источникам через citations — ИИ охотнее цитирует подтверждённые факты.");
  }

  // 5. Свежесть: lastmod задан (10)
  const hasLastmod = Boolean(options.lastmod);
  breakdown.freshness = {
    points: hasLastmod ? 10 : 0,
    max: 10,
    detail: hasLastmod ? `lastmod ${options.lastmod}` : "lastmod не задан",
  };
  if (!hasLastmod) {
    hints.push("Укажите дату обновления (lastmod) — свежие материалы приоритетнее для ИИ-ответов.");
  }

  // 6. Мета: title/description в рекомендуемых длинах (10)
  const titleLen = article.metaTitle.length;
  const descLen = article.metaDescription.length;
  const titlePoints = titleLen >= 30 && titleLen <= 60 ? 5 : titleLen > 0 ? 3 : 0;
  const descPoints = descLen >= 70 && descLen <= 160 ? 5 : descLen >= 50 && descLen <= 200 ? 3 : descLen > 0 ? 1 : 0;
  breakdown.meta = {
    points: titlePoints + descPoints,
    max: 10,
    detail: `title ${titleLen} симв., description ${descLen} симв.`,
  };
  if (titlePoints < 5 || descPoints < 5) {
    hints.push("Подгоните metaTitle под 30–60 и metaDescription под 70–160 символов.");
  }

  // 7. Объём: 800–4000 слов (5)
  const totalWords = wordCount(articlePlainText(article));
  const lengthPoints = totalWords >= 800 && totalWords <= 4000 ? 5 : totalWords >= 400 && totalWords <= 6000 ? 3 : 0;
  breakdown.length = {
    points: lengthPoints,
    max: 5,
    detail: `${totalWords} слов`,
  };
  if (lengthPoints === 0) {
    hints.push(totalWords < 400
      ? "Статья слишком короткая для цитирования — расширьте до 800+ слов."
      : "Статья слишком длинная — ИИ реже цитирует простыни, сократите до 4000 слов.");
  }

  const score = Object.values(breakdown).reduce((total, signal) => total + signal.points, 0);
  return {
    score: clamp(score, 0, 100),
    breakdown,
    hints,
    evaluatorVersion: GEO_CITABILITY_VERSION,
    checkedAt: (options.checkedAt ?? new Date()).toISOString(),
  };
}
