import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/**
 * 2.4 «Изображения»: формат файла по расширению.
 *
 * Проверяется только `src` из HTML: вес и реальный формат содержимого не
 * измеряются (файлы не скачиваются) — это записано в лимитах категории.
 * Поэтому GIF/BMP отмечаются отдельно от JPG/PNG: там выигрыш от WebP/AVIF
 * очевиден, а PNG может быть скриншотом с прозрачностью.
 */
const LEGACY_BY_EXTENSION: ReadonlyArray<{ pattern: RegExp; format: string }> = [
  { pattern: /\.(jpe?g)(?:[?#]|$)/i, format: "jpg" },
  { pattern: /\.png(?:[?#]|$)/i, format: "png" },
  { pattern: /\.gif(?:[?#]|$)/i, format: "gif" },
  { pattern: /\.bmp(?:[?#]|$)/i, format: "bmp" },
];

function formatOf(src: string): string | null {
  for (const entry of LEGACY_BY_EXTENSION) {
    if (entry.pattern.test(src)) return entry.format;
  }
  return null;
}

export const imgLegacyFormat: RuleDefinition = {
  id: "img_legacy_format",
  implVersion: "1.0.0",
  severity: "info",
  impact: 3,
  effort: 2,
  deps: ["helpers/extra-audit"],
  params: {},
  evaluate(page) {
    const images = page.extra?.images ?? [];
    const legacy = images.filter((image) => formatOf(image.src) !== null);
    if (legacy.length === 0) return [];

    const byFormat: Record<string, number> = {};
    for (const image of legacy) {
      const format = formatOf(image.src) ?? "unknown";
      byFormat[format] = (byFormat[format] ?? 0) + 1;
    }

    return [
      finding(
        imgLegacyFormat,
        page,
        `Изображений в устаревших форматах: ${legacy.length} — есть смысл в WebP/AVIF`,
        {
          total: images.length,
          legacy: legacy.length,
          byFormat,
          samples: legacy.slice(0, 3).map((image) => image.src),
        },
      ),
    ];
  },
};
