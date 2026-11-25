import { buildZip } from "./zip";

/**
 * Минимальный генератор DOCX (OOXML) без внешних зависимостей.
 *
 * §17.7 требует отдавать ТЗ копирайтеру в `.docx «SEO-center»`. Тянуть ради этого
 * библиотеку вроде `docx`/`officegen` не нужно: документ — это ZIP с пятью
 * XML-частями, а deflate уже есть в `node:zlib`. Плюс такого писателя в том, что
 * он детерминирован: одинаковая модель документа даёт одинаковые байты, поэтому
 * golden-тест проверяет и структуру, и повторяемость.
 *
 * Поддерживается ровно то, что нужно отчётам: заголовки 1–3, абзацы, маркированные
 * строки и простые таблицы с рамкой. Стили объявлены в `word/styles.xml`, поэтому
 * Word показывает структуру в навигации, а не просто жирный текст.
 */

export const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export interface DocxRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
}

export type DocxBlock =
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "paragraph"; text?: string; runs?: readonly DocxRun[] }
  | { type: "bullet"; text: string }
  | {
      type: "table";
      header: readonly string[];
      rows: readonly (readonly string[])[];
    };

export interface DocxDocument {
  blocks: readonly DocxBlock[];
}

/** A4 без полей-крайностей: 9026 twips — ширина текста при полях 2 см. */
const TABLE_WIDTH_TWIPS = 9026;

const HEADING_STYLE: Readonly<Record<1 | 2 | 3, string>> = {
  1: "Heading1",
  2: "Heading2",
  3: "Heading3",
};

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function runXml(run: DocxRun): string {
  const props: string[] = [];
  if (run.bold) props.push("<w:b/>");
  if (run.italic) props.push("<w:i/>");
  const rPr = props.length > 0 ? `<w:rPr>${props.join("")}</w:rPr>` : "";
  return `<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(run.text)}</w:t></w:r>`;
}

function paragraphXml(runs: readonly DocxRun[], style?: string): string {
  const pPr = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : "";
  return `<w:p>${pPr}${runs.map(runXml).join("")}</w:p>`;
}

function tableXml(header: readonly string[], rows: readonly (readonly string[])[]): string {
  const columns = Math.max(1, header.length, ...rows.map((row) => row.length));
  const width = Math.floor(TABLE_WIDTH_TWIPS / columns);
  const cell = (value: string, bold: boolean): string =>
    `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>` +
    paragraphXml([{ text: value, bold }]) +
    "</w:tc>";
  const row = (values: readonly string[], bold: boolean): string => {
    const cells: string[] = [];
    for (let index = 0; index < columns; index += 1) {
      cells.push(cell(values[index] ?? "", bold));
    }
    return `<w:tr>${cells.join("")}</w:tr>`;
  };

  return (
    "<w:tbl>" +
    '<w:tblPr><w:tblStyle w:val="TableGrid"/>' +
    '<w:tblW w:w="5000" w:type="pct"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
    `<w:tblGrid>${Array.from({ length: columns }, () => `<w:gridCol w:w="${width}"/>`).join("")}</w:tblGrid>` +
    row(header, true) +
    rows.map((values) => row(values, false)).join("") +
    "</w:tbl>" +
    // Word требует абзац после таблицы, иначе следующая таблица слипается с ней.
    "<w:p/>"
  );
}

function blockXml(block: DocxBlock): string {
  switch (block.type) {
    case "heading":
      return paragraphXml([{ text: block.text }], HEADING_STYLE[block.level]);
    case "paragraph":
      return paragraphXml(block.runs ?? [{ text: block.text ?? "" }]);
    case "bullet":
      return paragraphXml([{ text: block.text }], "Bullet");
    case "table":
      return tableXml(block.header, block.rows);
  }
}

export function buildDocumentXml(document: DocxDocument): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    "<w:body>" +
    document.blocks.map(blockXml).join("") +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
    '<w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" ' +
    'w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>' +
    "</w:body></w:document>"
  );
}

const CONTENT_TYPES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
  "</Types>";

const ROOT_RELS_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  "</Relationships>";

const DOCUMENT_RELS_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
  "</Relationships>";

const STYLES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
  "<w:docDefaults><w:rPrDefault><w:rPr>" +
  '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>' +
  '<w:sz w:val="22"/><w:szCs w:val="22"/>' +
  "</w:rPr></w:rPrDefault>" +
  '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault>' +
  "</w:docDefaults>" +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/>' +
  '<w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="360" w:after="120"/>' +
  '<w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/><w:szCs w:val="36"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/>' +
  '<w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/>' +
  '<w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/>' +
  '<w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="60"/>' +
  '<w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Bullet"><w:name w:val="List Paragraph"/>' +
  '<w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="425"/></w:pPr></w:style>' +
  '<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/>' +
  "<w:tblPr><w:tblBorders>" +
  '<w:top w:val="single" w:sz="4" w:space="0" w:color="808080"/>' +
  '<w:left w:val="single" w:sz="4" w:space="0" w:color="808080"/>' +
  '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="808080"/>' +
  '<w:right w:val="single" w:sz="4" w:space="0" w:color="808080"/>' +
  '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="808080"/>' +
  '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="808080"/>' +
  "</w:tblBorders></w:tblPr></w:style>" +
  "</w:styles>";

/** Собирает `.docx` из модели блоков. */
export function buildDocx(document: DocxDocument): Buffer {
  return buildZip([
    { name: "[Content_Types].xml", data: Buffer.from(CONTENT_TYPES_XML, "utf8") },
    { name: "_rels/.rels", data: Buffer.from(ROOT_RELS_XML, "utf8") },
    { name: "word/document.xml", data: Buffer.from(buildDocumentXml(document), "utf8") },
    {
      name: "word/_rels/document.xml.rels",
      data: Buffer.from(DOCUMENT_RELS_XML, "utf8"),
    },
    { name: "word/styles.xml", data: Buffer.from(STYLES_XML, "utf8") },
  ]);
}
