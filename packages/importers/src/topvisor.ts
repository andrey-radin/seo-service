/** TopVizor CSV/XLSX-подобный выгрузки: парсинг → `TopvisorPositionRow[]` (§12.3). */

export interface TopvisorPositionRow {
  phrase: string;
  /** Группа TopVizor из «Имя группы», если попала в колонку. */
  group?: string | null;
  date: string;
  organicPosition: number | null;
  status: "found" | "not_found" | "unavailable";
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Минимальный CSV-распарсер: без кавычек, с точкой с запятой и запятой. */
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]!;
    if (char === '"' && inQuotes && line[i + 1] === '"') {
      current += '"';
      i += 1;
      continue;
    }
    if (char === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (char === "," && !inQuotes) {
      out.push(current.trim());
      current = "";
      continue;
    }
    if (char === ";" && !inQuotes) {
      out.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  out.push(current.trim());
  return out;
}

/** Найти колонку по синонимам (случайная из примера TopVizor + универсальные синонимы). */
function columnIndex(header: string[], candidates: string[]): number {
  const wanted = new Set(candidates.map((candidate) => candidate.toLowerCase()));
  return header.findIndex((value) => wanted.has(value.toLowerCase()));
}

export function parseTopvisorCsv(raw: string): TopvisorPositionRow[] {
  const text = raw.replace(/^\uFEFF/, "").trimEnd();
  const lines = text.split(/\r?\n/);
  const header = splitCsvLine(lines[0] ?? "").map((value) => value.trim());
  if (header.length === 0) return [];

  const phraseIdx = columnIndex(header, [
    "запросы",
    "запрос",
    "запросы пользователя",
    "ключевое слово",
    "ключевая фраза",
    "фраза",
    "query",
    "keyword",
    "keywords",
  ]);
  const groupIdx = columnIndex(header, ["группа", "группа пользователя", "имя группы"]);

  // Колонки дат: как конкретные даты в TopVizor, так и универсальные названия.
  const dateColumns = header
    .map((value, index) => ({ value, index }))
    .filter(
      ({ value }) =>
        DATE_RE.test(value) || columnIndex([value], ["дата", "date", "дата снятия", "checked_at"]) >= 0,
    );

  const rows: TopvisorPositionRow[] = [];
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue;
    const row = splitCsvLine(line);
    if (row.length === 0) continue;
    const phrase = (phraseIdx >= 0 ? row[phraseIdx] : row[0])?.trim();
    if (!phrase) continue;
    const group = groupIdx >= 0 ? row[groupIdx]?.trim() || null : null;
    for (const { index } of dateColumns) {
      const rawValue = row[index];
      if (rawValue === undefined) continue;
      const trimmed = rawValue.trim();
      const position = trimmed === "" ? NaN : Number(trimmed);
      const date = DATE_RE.test(header[index]!) ? header[index]! : trimmed;
      if (!Number.isInteger(position) || position < 0) {
        rows.push({
          phrase,
          group,
          date,
          organicPosition: null,
          status: "unavailable",
        });
        continue;
      }
      rows.push({
        phrase,
        group,
        date,
        organicPosition: position,
        status: position >= 1 ? "found" : "not_found",
      });
    }
  }
  return rows;
}
