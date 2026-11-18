/**
 * Formula-injection защита для XLSX/CSV (ТЗ §8, §28.19).
 * XLSX-экспорт: только inline-строки/числа. CSV: UTF-8 с BOM.
 */

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

export function escapeSpreadsheetCell(value: string): string {
  return FORMULA_PREFIX.test(value) ? `'${value}` : value;
}

export type CellValue = string | number | boolean | null | undefined;

export function sanitizeRow(row: readonly CellValue[]): CellValue[] {
  return row.map((cell) => {
    if (typeof cell === "string") return escapeSpreadsheetCell(cell);
    return cell;
  });
}

function csvEscape(value: string): string {
  if (/[",\n\r;]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function toCsv(rows: readonly (readonly CellValue[])[], delimiter = ";"): string {
  const lines = rows.map((row) =>
    sanitizeRow(row)
      .map((cell) => {
        if (cell === null || cell === undefined) return "";
        return csvEscape(String(cell));
      })
      .join(delimiter),
  );
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

export function isFormulaInjection(value: string): boolean {
  return FORMULA_PREFIX.test(value);
}
