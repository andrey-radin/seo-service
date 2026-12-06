import { renderMermaidSVG } from "beautiful-mermaid";

/** SVG-диаграмма Mermaid в теме cockpit (тёмная — основная тема продукта). Серверный рендер. */
const THEME = {
  bg: "#121216",
  fg: "#f4f4f5",
  accent: "#34d399",
  muted: "#9d9da8",
  line: "#3f3f46",
  surface: "#1b1b21",
  border: "#27272a",
};

/** Убирает @import внешних шрифтов: CSP не пускает fonts.googleapis.com,
 *  а системный шрифт совпадает с остальным UI. */
function stripExternalImports(svg: string): string {
  return svg.replace(/@import\s+url\([^)]*\);?/g, "");
}

export default function MermaidDiagram({ code, label }: { code: string; label: string }) {
  const svg = stripExternalImports(renderMermaidSVG(code, THEME));
  return (
    <div
      className="overflow-x-auto rounded-lg border border-border bg-card p-4"
      role="img"
      aria-label={label}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
