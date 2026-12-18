import { buildZip } from "./zip";

/**
 * Минимальный генератор XLSX (OOXML) без внешних зависимостей.
 *
 * §16/F-T2-14 требует отчёт «Технический аудит full + xlsx». XLSX — это ZIP с
 * XML-частями, как и DOCX, поэтому используется тот же детерминированный
 * ZIP-писатель. Книга собирается из листов; строки — массивы значений.
 *
 * Строки пишутся как inline-строки (`t="inlineStr"`), без sharedStrings: так
 * файл проще и воспроизводим, а Excel/LibreOffice читают его штатно. Первая
 * строка каждого листа по умолчанию считается шапкой и получает жирный шрифт.
 */

export const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export type XlsxCellValue = string | number | null | undefined;
export type XlsxRow = readonly XlsxCellValue[];

export interface XlsxSheet {
  name: string;
  rows: readonly XlsxRow[];
  /** Сколько первых строк считать шапкой (по умолчанию 1). */
  headerRows?: number;
}

export interface XlsxWorkbook {
  sheets: readonly XlsxSheet[];
}

const MAX_SHEET_NAME = 31;
const INVALID_SHEET_CHARS = /[\\/?*[\]:]/g;

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Индекс колонки → буквы Excel (0 → A, 26 → AA). */
export function columnName(index: number): string {
  let value = index + 1;
  let name = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    value = Math.floor((value - 1) / 26);
  }
  return name;
}

/** Excel не допускает `[]:*?/\` и ограничивает имя 31 символом. */
export function sheetName(raw: string, fallback: string): string {
  const cleaned = raw.replace(INVALID_SHEET_CHARS, " ").trim();
  const name = cleaned.length > 0 ? cleaned : fallback;
  return name.slice(0, MAX_SHEET_NAME);
}

function cellXml(ref: string, value: XlsxCellValue, bold: boolean): string {
  const style = bold ? ' s="1"' : "";
  if (value === null || value === undefined || value === "") {
    return bold ? `<c r="${ref}"${style}/>` : "";
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return bold ? `<c r="${ref}"${style}/>` : "";
    return `<c r="${ref}"${style}><v>${value}</v></c>`;
  }
  return (
    `<c r="${ref}"${style} t="inlineStr"><is>` +
    `<t xml:space="preserve">${escapeXml(value)}</t>` +
    "</is></c>"
  );
}

function rowXml(rowIndex: number, row: XlsxRow, bold: boolean): string {
  const cells = row
    .map((value, columnIndex) => cellXml(`${columnName(columnIndex)}${rowIndex}`, value, bold))
    .join("");
  return `<row r="${rowIndex}">${cells}</row>`;
}

export function buildSheetXml(sheet: XlsxSheet): string {
  const headerRows = sheet.headerRows ?? 1;
  const rows = sheet.rows
    .map((row, index) => rowXml(index + 1, row, index < headerRows))
    .join("");
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    `<sheetData>${rows}</sheetData>` +
    "</worksheet>"
  );
}

const STYLES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<fonts count="2">' +
  '<font><sz val="11"/><name val="Calibri"/></font>' +
  '<font><b/><sz val="11"/><name val="Calibri"/></font>' +
  "</fonts>" +
  '<fills count="2"><fill><patternFill patternType="none"/></fill>' +
  '<fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="2">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
  "</cellXfs>" +
  "</styleSheet>";

function contentTypesXml(sheetCount: number): string {
  const overrides = Array.from(
    { length: sheetCount },
    (_, index) =>
      `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ` +
      'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
  ).join("");
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ' +
    'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    overrides +
    '<Override PartName="/xl/styles.xml" ' +
    'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    "</Types>"
  );
}

const ROOT_RELS_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" ' +
  'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" ' +
  'Target="xl/workbook.xml"/>' +
  "</Relationships>";

function workbookXml(names: readonly string[]): string {
  const sheets = names
    .map(
      (name, index) =>
        `<sheet name="${escapeXml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`,
    )
    .join("");
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    `<sheets>${sheets}</sheets>` +
    "</workbook>"
  );
}

function workbookRelsXml(sheetCount: number): string {
  const sheets = Array.from(
    { length: sheetCount },
    (_, index) =>
      `<Relationship Id="rId${index + 1}" ` +
      'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" ' +
      `Target="worksheets/sheet${index + 1}.xml"/>`,
  ).join("");
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    sheets +
    `<Relationship Id="rId${sheetCount + 1}" ` +
    'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" ' +
    'Target="styles.xml"/>' +
    "</Relationships>"
  );
}

/** Собирает `.xlsx` из книги листов. */
export function buildXlsx(workbook: XlsxWorkbook): Buffer {
  if (workbook.sheets.length === 0) {
    throw new Error("xlsx: нужен хотя бы один лист");
  }
  const names = workbook.sheets.map((sheet, index) =>
    sheetName(sheet.name, `Лист${index + 1}`),
  );
  const entries = [
    { name: "[Content_Types].xml", data: Buffer.from(contentTypesXml(names.length), "utf8") },
    { name: "_rels/.rels", data: Buffer.from(ROOT_RELS_XML, "utf8") },
    { name: "xl/workbook.xml", data: Buffer.from(workbookXml(names), "utf8") },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: Buffer.from(workbookRelsXml(names.length), "utf8"),
    },
    { name: "xl/styles.xml", data: Buffer.from(STYLES_XML, "utf8") },
    ...workbook.sheets.map((sheet, index) => ({
      name: `xl/worksheets/sheet${index + 1}.xml`,
      data: Buffer.from(buildSheetXml(sheet), "utf8"),
    })),
  ];
  return buildZip(entries);
}
