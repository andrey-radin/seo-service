#!/usr/bin/env node
/**
 * port-skills.mjs — перенос навыков донора seo-center (F2) в packages/skills.
 *
 * Источник: C:\Temp\opencode\seo-center-donor\.opencode\skills
 * Назначение: packages/skills/skills/<name>/
 * Пин: 459da797708478de471bed0727c92f5618e45cbb
 *
 * Правила:
 *  - seo-center-backup исключён (бэкап заменяется infra/restic + docs/deployment.md).
 *  - .json/.tsv: комментарий вставить нельзя — копируются как есть.
 *  - Файл не перезаписывается, если уже существует (идемпотентность).
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const SRC = "C:\\Temp\\opencode\\seo-center-donor\\.opencode\\skills";
const DEST = join(repoRoot, "packages/skills/skills");
const EXCLUDE = new Set(["seo-center-backup"]);

const NO_COMMENT = new Set([".json", ".tsv"]);

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

function main() {
  let copied = 0;
  let excluded = 0;
  let unchanged = 0;
  for (const skillDir of readdirSync(SRC, { withFileTypes: true })) {
    if (!skillDir.isDirectory()) continue;
    if (EXCLUDE.has(skillDir.name)) {
      console.log(`[skip] ${skillDir.name} (excluded)`);
      excluded++;
      continue;
    }
    const srcDir = join(SRC, skillDir.name);
    for (const source of walk(srcDir)) {
      const rel = `${skillDir.name}/${source.slice(srcDir.length + 1).replace(/\\/g, "/")}`;
      const dest = join(DEST, rel);
      const ext = source.slice(source.lastIndexOf(".")).toLowerCase();
      mkdirSync(dirname(dest), { recursive: true });

      const raw = readFileSync(source, "utf8");
      let shebang = "";
      let text = raw;
      if (raw.startsWith("#!")) {
        const nl = raw.indexOf("\n");
        shebang = raw.slice(0, nl + 1);
        text = raw.slice(nl + 1);
      }

      let output;
      if (ext === ".md") {
        output = text.replace(/^\uFEFF/, "");
      } else if (NO_COMMENT.has(ext)) {
        cpSync(source, dest, { force: true });
        copied++;
        continue;
      } else {
        output = `${shebang}${text}`;
      }

      if (existsSync(dest)) {
        const current = readFileSync(dest, "utf8");
        if (current === output) {
          console.log(`[same]  ${rel}`);
          unchanged++;
          continue;
        }
      }
      writeFileSync(dest, output, "utf8");
      console.log(`[port]  ${rel}`);
      copied++;
    }
  }
  console.log(`\nport-skills: ported=${copied} unchanged=${unchanged} excluded=${excluded}`);
}

main();
