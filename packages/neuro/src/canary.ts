import type { NeuroEngine } from "./types";

/**
 * Патч v3.8.1 §4: canary-мониторинг парсеров ИИ.
 *
 * Ежедневный эталонный запрос («столица Франции») на каждом движке сравнивается
 * с golden-фикстурой структуры ответа. Если структура (наличие сносок, блоков
 * источников, длина ответа) отклонилась более чем на DRIFT_THRESHOLD,
 * парсер помечается `drifted` — новые проверки движка ставятся на паузу с
 * уведомлением разработчику, чтобы не засорять базу некорректными данными.
 */

export const CANARY_QUERY = "столица Франции";
export const DRIFT_THRESHOLD_PERCENT = 20;

/** Структурные признаки ответа, которые парсер ожидает увидеть. */
export interface AnswerStructure {
  /** Ответ непустой. */
  hasAnswer: boolean;
  /** Есть блок источников / сносок. */
  hasSources: boolean;
  /** Число извлечённых ссылок-источников. */
  sourceCount: number;
  /** Длина текста ответа, символов. */
  answerLength: number;
  /** Число абзацев/блоков в ответе. */
  blockCount: number;
}

export interface StructureDiff {
  engine: NeuroEngine;
  driftPercent: number;
  /** Отклонившиеся признаки: имя → [golden, current]. */
  deviations: Record<string, [number, number]>;
  drifted: boolean;
}

/** Golden-ожидания по движкам (§13.1: spike-данные, обновляются вместе с парсером). */
export const GOLDEN_STRUCTURES: Readonly<
  Record<NeuroEngine, Pick<AnswerStructure, "hasSources" | "sourceCount" | "answerLength" | "blockCount">>
> = {
  yandex: { hasSources: true, sourceCount: 3, answerLength: 900, blockCount: 3 },
  alisa: { hasSources: false, sourceCount: 0, answerLength: 700, blockCount: 2 },
  google: { hasSources: true, sourceCount: 5, answerLength: 1100, blockCount: 4 },
  gemini: { hasSources: false, sourceCount: 0, answerLength: 1000, blockCount: 3 },
  chatgpt: { hasSources: true, sourceCount: 4, answerLength: 1200, blockCount: 4 },
  claude: { hasSources: true, sourceCount: 3, answerLength: 1100, blockCount: 3 },
  perplexity: { hasSources: true, sourceCount: 8, answerLength: 1500, blockCount: 6 },
  deepseek: { hasSources: false, sourceCount: 0, answerLength: 1000, blockCount: 3 },
  qwen: { hasSources: false, sourceCount: 0, answerLength: 900, blockCount: 3 },
  gigachat: { hasSources: true, sourceCount: 2, answerLength: 800, blockCount: 3 },
};

function percentDeviation(golden: number, current: number): number {
  if (golden === 0) return current === 0 ? 0 : 100;
  return Math.round(Math.abs(current - golden) / golden * 1000) / 10;
}

/** Сравнение структуры текущего ответа с golden: drift — если >порога. */
export function compareStructure(
  engine: NeuroEngine,
  current: AnswerStructure,
): StructureDiff {
  const golden = GOLDEN_STRUCTURES[engine];
  const deviations: Record<string, [number, number]> = {};
  let sum = 0;
  let count = 0;

  const track = (name: string, goldenValue: number, currentValue: number): void => {
    const dev = percentDeviation(goldenValue, currentValue);
    if (dev > DRIFT_THRESHOLD_PERCENT) {
      deviations[name] = [goldenValue, currentValue];
    }
    sum += dev;
    count += 1;
  };

  track("sourceCount", golden.sourceCount, current.sourceCount);
  track("answerLength", golden.answerLength, current.answerLength);
  track("blockCount", golden.blockCount, current.blockCount);

  // Наличие блока источников — бинарный критерий: пропал = drifted сразу.
  if (golden.hasSources && !current.hasSources) {
    deviations.hasSources = [1, 0];
    sum += 100;
    count += 1;
  }
  if (!current.hasAnswer) {
    deviations.hasAnswer = [1, 0];
    sum += 100;
    count += 1;
  }

  const driftPercent = count > 0 ? Math.round((sum / count) * 10) / 10 : 0;
  return {
    engine,
    driftPercent,
    deviations,
    drifted: driftPercent > DRIFT_THRESHOLD_PERCENT,
  };
}
