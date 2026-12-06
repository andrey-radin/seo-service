import { renderMermaidSVG } from "beautiful-mermaid";

/** SVG-диаграмма Mermaid в теме интерфейса (zinc + emerald). Серверный рендер. */
const THEME = {
  bg: "#ffffff",
  fg: "#27272a",
  accent: "#059669",
  muted: "#71717a",
  line: "#d4d4d8",
  surface: "#f4f4f5",
  border: "#e4e4e7",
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
      className="overflow-x-auto rounded-lg border border-zinc-200 bg-white p-4"
      role="img"
      aria-label={label}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
