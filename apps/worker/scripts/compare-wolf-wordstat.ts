import { readFileSync, writeFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { createDb } from "@seo/db";
import { defaultDotEnvPaths, loadRuntimeDotEnv } from "@seo/shared";

loadRuntimeDotEnv(defaultDotEnvPaths());

const PROJECT_ID = "cd41bb98-836d-4389-8d37-a582c40295ec";
const OUT = "D:/template/data/reports/wolf";
const norm = (value: string): string => value.toLocaleLowerCase("ru-RU").replace(/\s+/gu, " ").trim();

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!;
    if (char === '"' && quoted && line[index + 1] === '"') {
      cell += '"';
      index += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      cells.push(cell);
      cell = "";
    } else {
      cell += char;
    }
  }
  cells.push(cell);
  return cells;
}

async function main(): Promise<void> {
  const lines = readFileSync(`${OUT}/wolf-wordstat-queue.csv`, "utf8")
    .replace(/^\uFEFF/u, "")
    .split(/\r?\n/u)
    .filter(Boolean);
  const header = parseCsvLine(lines[0]!);
  const queryIndex = header.indexOf("query");
  const groupIndex = header.indexOf("group");
  const top = lines.slice(1).map((line) => {
    const cells = parseCsvLine(line);
    return { query: cells[queryIndex]!, group: cells[groupIndex]! };
  });

  const handle = createDb(process.env.DATABASE_URL!);
  try {
    const result = await handle.withSystem(() => handle.db.execute<{ phrase: string; shows: number }>(sql`
      SELECT phrase, shows FROM wordstat_results WHERE project_id = ${PROJECT_ID}
    `));
    const byPhrase = new Map<string, number>();
    for (const row of result.rows) {
      const key = norm(row.phrase);
      const previous = byPhrase.get(key);
      if (previous === undefined || Number(row.shows) > previous) byPhrase.set(key, Number(row.shows));
    }
    const matched = top.map((row) => ({
      ...row,
      wordstatShows: byPhrase.get(norm(row.query)) ?? null,
      comparisonStatus: byPhrase.has(norm(row.query)) ? "matched" : "not_returned",
    }));
    const groups = new Map<string, { total: number; matched: number }>();
    for (const row of matched) {
      const group = groups.get(row.group) ?? { total: 0, matched: 0 };
      group.total += 1;
      if (row.wordstatShows !== null) group.matched += 1;
      groups.set(row.group, group);
    }
    const summary = {
      topvizorQueries: top.length,
      wordstatRows: result.rows.length,
      wordstatUnique: byPhrase.size,
      matched: matched.filter((row) => row.wordstatShows !== null).length,
      coverage: matched.filter((row) => row.wordstatShows !== null).length / top.length,
      groups: Object.fromEntries(groups),
    };
    writeFileSync(`${OUT}/wordstat-topvizor-comparison.json`, JSON.stringify(summary, null, 2));
    const escape = (value: unknown): string => `"${String(value ?? "").replace(/"/gu, '""')}"`;
    writeFileSync(`${OUT}/wordstat-topvizor-comparison.csv`, [
      "query,group,wordstatShows,comparisonStatus",
      ...matched.map((row) => [
        escape(row.query),
        escape(row.group),
        row.wordstatShows ?? "",
        row.comparisonStatus,
      ].join(",")),
    ].join("\n"), "utf8");
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
