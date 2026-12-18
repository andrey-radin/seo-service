/**
 * Статистика серийных замеров видимости в ИИ-ответах.
 *
 * Методология (habr.com/ru/articles/1102722): один ответ движка на промпт
 * случаен, поэтому видимость — это доля повторов, где сайт попал в ответ,
 * вместе с доверительным интервалом. Интервал — Уилсона (1927), не обычный
 * Вальда: он не уходит за [0,1] при малых n и k=0/n (NIST).
 */

export interface ConfidenceInterval {
  low: number;
  high: number;
}

/** Уровень доверия 95% (z = 1.96) — как в примерах статьи. */
export const VISIBILITY_Z = 1.96;

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/**
 * Интервал Уилсона для доли `k/n` при уровне доверия z (по умолчанию 1.96,
 * т.е. 95%). `null` при n=0 — данных нет, а не «ноль».
 */
export function wilsonInterval(
  successes: number,
  total: number,
  z: number = VISIBILITY_Z,
): ConfidenceInterval | null {
  if (!Number.isFinite(total) || total <= 0) return null;
  if (!Number.isFinite(successes) || successes < 0) {
    throw new RangeError("wilsonInterval: successes должен быть >= 0");
  }
  const k = Math.min(successes, total);
  const n = total;
  const z2 = z * z;
  const phat = k / n;
  const denominator = 1 + z2 / n;
  const center = (phat + z2 / (2 * n)) / denominator;
  const half =
    (z * Math.sqrt((phat * (1 - phat)) / n + z2 / (4 * n * n))) / denominator;
  return {
    low: round4(Math.max(0, center - half)),
    high: round4(Math.min(1, center + half)),
  };
}

/**
 * Сколько повторов промпта нужно для ошибки ±`margin` (в долях, напр. 0.2 =
 * ±20 п.п.) при 95% доверии. Консервативная оценка NIST при доле 0.5 —
 * даёт верхнюю границу для любой реальной доли: ceil(z²·0.25/margin²).
 */
export function repeatsNeeded(
  margin: number,
  z: number = VISIBILITY_Z,
): number {
  if (!Number.isFinite(margin) || margin <= 0 || margin >= 1) {
    throw new RangeError("repeatsNeeded: margin должен быть в (0, 1)");
  }
  return Math.ceil((z * z * 0.25) / (margin * margin));
}
