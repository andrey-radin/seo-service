import { createHash } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { buildDocx, buildDocumentXml, DOCX_MIME } from "./docx";

/** Golden-тесты DOCX (§17.7): структура ZIP/OOXML и повторяемость байтов. */

interface ZipEntry {
  name: string;
  data: Buffer;
  crcOk: boolean;
}

/** Минимальный разбор ZIP по central directory — без внешних зависимостей. */
function readZip(buffer: Buffer): Map<string, ZipEntry> {
  const endOffset = buffer.length - 22;
  expect(buffer.readUInt32LE(endOffset)).toBe(0x06054b50);
  const count = buffer.readUInt16LE(endOffset + 10);
  let cursor = buffer.readUInt32LE(endOffset + 16);

  const entries = new Map<string, ZipEntry>();
  for (let index = 0; index < count; index += 1) {
    expect(buffer.readUInt32LE(cursor)).toBe(0x02014b50);
    const crc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const size = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.toString("utf8", cursor + 46, cursor + 46 + nameLength);

    expect(buffer.readUInt32LE(localOffset)).toBe(0x04034b50);
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const data = inflateRawSync(buffer.subarray(dataStart, dataStart + compressedSize));

    expect(data.length).toBe(size);
    entries.set(name, { name, data, crcOk: crc === crc32(data) });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) === 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Отпечаток содержимого частей: имя + sha256 распакованных данных, по порядку
 * имён. Не зависит от компрессии и платформы, но меняется от любой правки
 * OOXML — это и есть «golden» отчёта (QA-04).
 */
function partsDigest(parts: Map<string, { data: Buffer }>): string {
  const hash = createHash("sha256");
  for (const name of [...parts.keys()].sort()) {
    hash.update(name);
    hash.update("\0");
    hash.update(createHash("sha256").update(parts.get(name)!.data).digest("hex"));
    hash.update("\0");
  }
  return hash.digest("hex");
}

const document = {
  blocks: [
    { type: "heading" as const, level: 1 as const, text: "ТЗ на копирайтинг" },
    {
      type: "paragraph" as const,
      runs: [
        { text: "Запрос: " },
        { text: "окна пвх", bold: true },
      ],
    },
    { type: "bullet" as const, text: "Объём: 1200–1800 слов" },
    {
      type: "table" as const,
      header: ["Термин", "Покрытие"],
      rows: [
        ["окно", "90%"],
        ["монтаж <под ключ> & монтаж", "80%"],
      ],
    },
  ],
};

describe("buildDocx", () => {
  it("собирает валидный ZIP с пятью OOXML-частями и верными CRC", () => {
    const buffer = buildDocx(document);
    expect(buffer.readUInt32LE(0)).toBe(0x04034b50);

    const parts = readZip(buffer);
    expect([...parts.keys()].sort()).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "word/_rels/document.xml.rels",
      "word/document.xml",
      "word/styles.xml",
    ]);
    for (const entry of parts.values()) expect(entry.crcOk).toBe(true);

    const contentTypes = parts.get("[Content_Types].xml")!.data.toString("utf8");
    expect(contentTypes).toContain(DOCX_MIME);
    const styles = parts.get("word/styles.xml")!.data.toString("utf8");
    expect(styles).toContain('w:styleId="Heading1"');
    expect(styles).toContain('w:styleId="TableGrid"');
  });

  it("переносит текст в document.xml и экранирует XML", () => {
    const parts = readZip(buildDocx(document));
    const xml = parts.get("word/document.xml")!.data.toString("utf8");
    expect(xml).toContain('w:pStyle w:val="Heading1"');
    expect(xml).toContain("ТЗ на копирайтинг");
    expect(xml).toContain("<w:b/>");
    expect(xml).toContain("монтаж &lt;под ключ&gt; &amp; монтаж");
    expect(xml).toContain("<w:tbl>");
    expect(xml).toContain('<w:tblStyle w:val="TableGrid"/>');
    // Три колонки не появляются: ширина считается по самой длинной строке.
    expect(xml.match(/<w:gridCol /g)?.length).toBe(2);
  });

  it("детерминирован: одинаковый документ → одинаковые байты", () => {
    expect(buildDocx(document).equals(buildDocx(document))).toBe(true);
  });

  it("golden: отпечаток всех частей OOXML не изменился", () => {
    // Эталон снят с текущей реализации. Изменился — значит поменялся сам
    // отчёт: правка осознанная, и константу нужно обновить вместе с ней.
    expect(partsDigest(readZip(buildDocx(document)))).toBe(
      "364af43246d79ffa02a157ffe8a81da40ff00dfb484ddc9df146a364f0297abe",
    );
  });

  it("пустой документ остаётся валидным (тело + sectPr)", () => {
    const xml = buildDocumentXml({ blocks: [] });
    expect(xml).toContain("<w:body>");
    expect(xml).toContain("<w:sectPr>");
    const parts = readZip(buildDocx({ blocks: [] }));
    expect(parts.size).toBe(5);
  });
});

describe("buildDocx с изображениями (спека docx-mermaid)", () => {
  // 1×1 PNG.
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  const doc = {
    blocks: [
      { type: "heading" as const, level: 1 as const, text: "Отчёт" },
      { type: "image" as const, png, widthPx: 100, heightPx: 50, alt: "Схема" },
    ],
  };

  it("image-блок → media-часть, drawing-разметка и rels", () => {
    const parts = readZip(buildDocx(doc));
    expect(parts.has("word/media/image1.png")).toBe(true);
    expect(parts.get("word/media/image1.png")!.data.equals(png)).toBe(true);

    const xml = parts.get("word/document.xml")!.data.toString("utf8");
    expect(xml).toContain("<w:drawing>");
    expect(xml).toContain('r:embed="rId2"');
    expect(xml).toContain('cx="952500"'); // 100px × 9525 EMU
    expect(xml).toContain('cy="476250"');
    expect(xml).toContain('name="Схема"');

    const rels = parts.get("word/_rels/document.xml.rels")!.data.toString("utf8");
    expect(rels).toContain('Target="media/image1.png"');
    expect(rels).toContain('Id="rId2"');

    const types = parts.get("[Content_Types].xml")!.data.toString("utf8");
    expect(types).toContain('Extension="png"');
    expect(types).toContain("image/png");
  });

  it("без изображений выход байт-в-байт прежний", () => {
    const parts = readZip(buildDocx(document));
    expect([...parts.keys()].some((name) => name.includes("media"))).toBe(false);
    const types = parts.get("[Content_Types].xml")!.data.toString("utf8");
    expect(types).not.toContain('Extension="png"');
  });
});
