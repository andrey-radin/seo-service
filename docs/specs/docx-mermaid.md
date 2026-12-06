# docx-mermaid — схемы Mermaid в DOCX-отчётах

## Цель

DOCX-отчёты (`@seo/reports`) должны уметь вставлять изображения. Первая
реальная схема — цикл SEO/GEO-работ в еженедельном дайджесте
(`weekly_digest`): «Семантика → Контент → Гейты → Публикация →
Мониторинг → Дайджест».

## Дизайн

- `docx.ts`: новый тип блока `{ type: "image"; png; widthPx; heightPx;
  alt? }`. OOXML: `w:drawing/ wp:inline` с `wp:extent` в EMU
  (px × 9525 при 96 dpi), rels `rId2…` → `word/media/imageN.png`,
  `[Content_Types].xml` получает `Default png` только когда есть
  картинки. Порядок частей и rId детерминированы (порядок блоков).
- `mermaid.ts` (новый): `renderMermaidPng(code, opts)` —
  `beautiful-mermaid` SVG → sharp PNG. `<style>`-блок чистится от
  `@import` (внешние ресурсы при рендере не грузим). Целевая ширина
  ~1200 px (A4 ≈ 600 px @96dpi, запас ×2 для печати).
- `weekly-digest.ts`: `WeeklyDigestInput.loopDiagram?: {png,widthPx,
  heightPx}` — image-блок после заголовка, если передан.
- `report.ts`: в `renderWeeklyDigestReport` рендерится
  `WEEKLY_DIGEST_LOOP` (mermaid-исходник в reports); ошибка рендера →
  секция пропускается, отчёт не падает.

## Зависимости

`@seo/reports` += `beautiful-mermaid@1.1.3` (как в apps/web),
`sharp` (та же линия 0.35.x, что уже в lockfile через next).

## Границы

- Никаких сетевых запросов при генерации PNG (SVG → локальный рендер).
- Без картинок поведение DOCX байт-в-байт прежнее (golden-тест жив).
- Mermaid-код — только статические константы кода, не пользовательский
  ввод (injection в SVG исключён конструкцией).
