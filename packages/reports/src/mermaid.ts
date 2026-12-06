import { renderMermaidSVG } from "beautiful-mermaid";
import sharp from "sharp";
import type { DocxImage } from "./docx";

/**
 * Спека docx-mermaid: Mermaid → PNG для вставки в DOCX-отчёты.
 *
 * Рендер полностью локальный: beautiful-mermaid строит SVG синхронно,
 * sharp растеризует его через librsvg — внешних запросов нет.
 * Mermaid-код приходит только из констант кода (не пользовательский
 * ввод), поэтому экранирование не требуется.
 */

const THEME = {
  bg: "#ffffff",
  fg: "#27272a",
  accent: "#059669",
  muted: "#71717a",
  line: "#d4d4d8",
  surface: "#f4f4f5",
  border: "#e4e4e7",
};

/** Ширина PNG под A4 (≈600 px @96 dpi) с запасом ×2 для печати. */
const TARGET_WIDTH_PX = 1200;

/** Убирает @import внешних шрифтов — librsvg их не грузит, а детерминизм важен. */
function stripExternalImports(svg: string): string {
  return svg.replace(/@import\s+url\([^)]*\);?/g, "");
}

function svgSize(svg: string): { width: number; height: number } | null {
  const match = /<svg[^>]*\swidth="([\d.]+)"[^>]*\sheight="([\d.]+)"/.exec(svg);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
    ? { width, height }
    : null;
}

/**
 * Рендерит Mermaid-диаграмму в PNG. Возвращает null на невалидном коде —
 * вызывающий код решает, пропускать ли схему (отчёт не должен падать).
 */
export async function renderMermaidPng(
  code: string,
  options: { targetWidthPx?: number } = {},
): Promise<(DocxImage & { widthPx: number; heightPx: number }) | null> {
  try {
    const svg = stripExternalImports(renderMermaidSVG(code, THEME));
    const size = svgSize(svg);
    if (!size) return null;

    const targetWidth = options.targetWidthPx ?? TARGET_WIDTH_PX;
    const { data, info } = await sharp(Buffer.from(svg, "utf8"))
      .resize({ width: targetWidth })
      .png()
      .toBuffer({ resolveWithObject: true });
    if (info.width === undefined || info.height === undefined) return null;

    return { png: data, widthPx: info.width, heightPx: info.height };
  } catch {
    return null;
  }
}
