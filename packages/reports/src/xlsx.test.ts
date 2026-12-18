import { createHash } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { buildSheetXml, buildXlsx, columnName, sheetName, XLSX_MIME } from "./xlsx";

/** Golden-тесты XLSX (F-T2-14): структура ZIP/OOXML и повторяемость байтов. */

function readZip(buffer: Buffer): Map<string, Buffer> {
  const endOffset = buffer.length - 22;
  expect(buffer.readUInt32LE(endOffset)).toBe(0x06054b50);
  const count = buffer.readUInt16LE(endOffset + 10);
  let cursor = buffer.readUInt32LE(endOffset + 16);
  const entries = new Map<string, Buffer>();
  for (let index = 0; index < count; index += 1) {
    expect(buffer.readUInt32LE(cursor)).toBe(0x02014b50);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.toString("utf8", cursor + 46, cursor + 46 + nameLength);
    expect(buffer.readUInt32LE(localOffset)).toBe(0x04034b50);
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    entries.set(
      name,
      inflateRawSync(buffer.subarray(dataStart, dataStart + compressedSize)),
    );
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

const workbook = {
  sheets: [
    {
      name: "Находки",
      rows: [
        ["rule_id", "severity", "url", "penalty"],
        ["h1_missing", "critical", "https://site.test/a?x=1&y=2", 30],
        ["thin_content", "warning", null, 4.5],
        ["special", "info", "a <b> & c", ""],
      ],
    },
    {
      name: "Скоры",
      rows: [
        ["kind", "value"],
        ["seo", 47],
      ],
    },
  ],
};

describe("buildXlsx", () => {
  it("собирает валидный ZIP с workbook, листами и стилями", () => {
    const buffer = buildXlsx(workbook);
    expect(buffer.readUInt32LE(0)).toBe(0x04034b50);

    const parts = readZip(buffer);
    expect([...parts.keys()].sort()).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/_rels/workbook.xml.rels",
      "xl/styles.xml",
      "xl/workbook.xml",
      "xl/worksheets/sheet1.xml",
      "xl/worksheets/sheet2.xml",
    ]);

    const contentTypes = parts.get("[Content_Types].xml")!.toString("utf8");
    expect(contentTypes).toContain(XLSX_MIME);
    expect(contentTypes).toContain("/xl/worksheets/sheet2.xml");

    const book = parts.get("xl/workbook.xml")!.toString("utf8");
    expect(book).toContain('name="Находки"');
    expect(book).toContain('name="Скоры"');
  });

  it("пишет inline-строки, числа и экранирует XML", () => {
    const parts = readZip(buildXlsx(workbook));
    const sheet = parts.get("xl/worksheets/sheet1.xml")!.toString("utf8");

    expect(sheet).toContain('<c r="A1" s="1" t="inlineStr">');
    expect(sheet).toContain("https://site.test/a?x=1&amp;y=2");
    expect(sheet).toContain('<c r="D2"><v>30</v></c>');
    expect(sheet).toContain('<c r="D3"><v>4.5</v></c>');
    expect(sheet).toContain("a &lt;b&gt; &amp; c");
    // Пустая ячейка без стиля не создаётся (null в строке данных).
    expect(sheet).not.toContain('<c r="C3"');
  });

  it("детерминирован: одинаковая книга → одинаковые байты", () => {
    expect(buildXlsx(workbook).equals(buildXlsx(workbook))).toBe(true);
  });

  it("golden: отпечаток всех частей OOXML не изменился", () => {
    // Эталон снят с текущей реализации. Изменился — значит поменялся сам
    // отчёт: правка осознанная, и константу нужно обновить вместе с ней.
    const parts = readZip(buildXlsx(workbook));
    const hash = createHash("sha256");
    for (const name of [...parts.keys()].sort()) {
      hash.update(name);
      hash.update("\0");
      hash.update(createHash("sha256").update(parts.get(name)!).digest("hex"));
      hash.update("\0");
    }
    expect(hash.digest("hex")).toBe(
      "7a804411086fb769a67d63d1d45f1e6c62903b378ace2d4032ddbb303e9f5401",
    );
  });

  it("нормализует имена листов и колонок", () => {
    expect(columnName(0)).toBe("A");
    expect(columnName(25)).toBe("Z");
    expect(columnName(26)).toBe("AA");
    expect(columnName(701)).toBe("ZZ");
    expect(sheetName("a/b:c*d?e[f]g", "Лист")).toBe("a b c d e f g");
    expect(sheetName("x".repeat(40), "Лист")).toHaveLength(31);
    expect(sheetName("   ", "Лист1")).toBe("Лист1");
  });

  it("пустая книга отвергается", () => {
    expect(() => buildXlsx({ sheets: [] })).toThrow("хотя бы один лист");
  });

  it("buildSheetXml без шапки не выделяет первую строку", () => {
    const xml = buildSheetXml({ name: "x", rows: [["a"]], headerRows: 0 });
    expect(xml).not.toContain('s="1"');
  });
});
