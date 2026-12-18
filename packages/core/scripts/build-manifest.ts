import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * build:manifest (§17.22) — Node, без bundler/metafile.
 *
 * rules-manifest.json = {
 *   core_helpers_version,
 *   shared_reachable_hash,
 *   rules: sorted[{id, impl_version, params, severity, impact, effort, deps, source_hash}],
 *   ruleset_version = sha256(stable_stringify({core_helpers_version, shared_reachable_hash, rules}))
 * }
 *
 * shared_reachable_hash = sha256(содержимое всех модулей packages/shared, достижимых
 * из helpers по import-graph; type-only imports НЕ учитываются).
 */

const here = dirname(fileURLToPath(import.meta.url));
const coreRoot = resolve(here, "..");
const repoRoot = resolve(coreRoot, "../..");
const helpersDir = join(coreRoot, "src/helpers");
const rulesDir = join(coreRoot, "src/rules");
const sharedSrc = join(repoRoot, "packages/shared/src");
const manifestPath = join(coreRoot, "rules-manifest.json");

interface ParsedImports {
  value: string[];
  type: string[];
}

const STATEMENT_RE = /(?:^|\n)\s*(import|export)\s+([\s\S]*?);/g;
const BARE_IMPORT_RE = /^(import)\s+["']([^"']+)["']$/;

function parseImports(source: string): ParsedImports {
  const value: string[] = [];
  const type: string[] = [];

  for (const match of source.matchAll(STATEMENT_RE)) {
    const keyword = match[1]!;
    const body = match[2]!.trim();

    const bare = BARE_IMPORT_RE.exec(`${keyword} ${body}`);
    if (bare) {
      value.push(bare[2]!);
      continue;
    }

    const fromMatch = /\bfrom\s+["']([^"']+)["']$/.exec(body);
    if (!fromMatch) continue;
    const spec = fromMatch[1]!;

    const head = body.slice(0, body.lastIndexOf("from")).trim();
    if (/^type\b/.test(head)) {
      type.push(spec);
      continue;
    }

    const braces = /\{([\s\S]*)\}/.exec(head);
    if (braces) {
      const specifiers = braces[1]!
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean);
      if (specifiers.length > 0 && specifiers.every((entry) => entry.startsWith("type "))) {
        type.push(spec);
        continue;
      }
    }

    value.push(spec);
  }

  return { value, type };
}

function resolveSpecifier(spec: string, fromFile: string): string | null {
  if (spec.startsWith("node:")) return null;
  if (spec.startsWith("@seo/shared")) {
    const subpath = spec.slice("@seo/shared".length).replace(/^\//, "");
    const target = subpath ? join(sharedSrc, subpath) : join(sharedSrc, "index.ts");
    return toTsFile(target);
  }
  if (spec.startsWith(".")) {
    return toTsFile(resolve(dirname(fromFile), spec));
  }
  // Внешний пакет — не входит в shared_reachable_hash.
  return null;
}

function toTsFile(path: string): string | null {
  const candidates = [path, path.replace(/\.js$/, ".ts"), `${path}.ts`, join(path, "index.ts")];
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // пробуем следующий вариант
    }
  }
  return null;
}

function walkTs(dir: string): string[] {
  const result: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      result.push(...walkTs(full));
    } else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      result.push(full);
    }
  }
  return result;
}

/** Модули packages/shared, достижимые из helpers по value-импортам. */
function sharedReachableFiles(): string[] {
  const visited = new Set<string>();
  const sharedFiles = new Set<string>();
  const queue: string[] = [];

  for (const helperFile of walkTs(helpersDir)) {
    queue.push(helperFile);
  }

  while (queue.length > 0) {
    const file = queue.pop()!;
    if (visited.has(file)) continue;
    visited.add(file);

    const source = readFileSync(file, "utf8");
    const imports = parseImports(source);
    for (const spec of imports.value) {
      const resolved = resolveSpecifier(spec, file);
      if (!resolved) continue;
      if (resolved.startsWith(sharedSrc)) sharedFiles.add(resolved);
      if (!visited.has(resolved)) queue.push(resolved);
    }
  }

  return [...sharedFiles].sort();
}

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function stableStringify(value: unknown): string {
  const sort = (input: unknown): unknown => {
    if (input === null || typeof input !== "object") return input;
    if (Array.isArray(input)) return input.map(sort);
    const record = input as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      if (record[key] === undefined) continue;
      out[key] = sort(record[key]);
    }
    return out;
  };
  return JSON.stringify(sort(value));
}

function build(): void {
  const helperFiles = walkTs(helpersDir);
  if (helperFiles.length === 0) {
    throw new Error(`No helper modules found in ${helpersDir}`);
  }

  const versionSource = readFileSync(join(helpersDir, "version.ts"), "utf8");
  const versionMatch = /CORE_HELPERS_VERSION\s*=\s*"([^"]+)"/.exec(versionSource);
  if (!versionMatch) {
    throw new Error("CORE_HELPERS_VERSION not found in helpers/version.ts");
  }
  const coreHelpersVersion = versionMatch[1]!;

  // helpers_hash — содержимое всех helper-модулей (без version.ts, он кодируется
  // отдельно core_helpers_version). Позволяет gate (2): правка helpers без bump версии.
  const helperHashInput = (() => {
    const files = walkTs(helpersDir).filter((file) => basename(file) !== "version.ts");
    return files
      .map((file) => `${relative(coreRoot, file).replace(/\\/g, "/")}\n${readFileSync(file, "utf8")}`)
      .sort()
      .join("\n");
  })();

  const sharedFiles = sharedReachableFiles();
  const sharedHashInput = sharedFiles
    .map((file) => `${relative(repoRoot, file).replace(/\\/g, "/")}\n${readFileSync(file, "utf8")}`)
    .join("\n");

  // Импорт реестра правил даёт id→файл через конвенцию имени модуля;
  // метаданные берём из самих модулей, чтобы не дублировать значения.
  const ruleFiles = walkTs(rulesDir).filter(
    (file) => basename(file) !== "index.ts" && basename(file) !== "types.ts",
  );

  const rules = ruleFiles
    .map((file) => {
      const source = readFileSync(file, "utf8");
      const meta = /export const \w+: RuleDefinition = \{([\s\S]*?)\n\};/.exec(source);
      if (!meta) {
        throw new Error(`Cannot parse rule metadata in ${file}`);
      }
      const body = meta[1]!;

      const str = (name: string): string => {
        const match = new RegExp(`${name}:\\s*"([^"]*)"`).exec(body);
        if (!match) throw new Error(`Rule ${file}: missing "${name}"`);
        return match[1]!;
      };

      const paramsMatch = /params:\s*\{([^}]*)\}/.exec(body);
      const params: Record<string, number> = {};
      if (paramsMatch && paramsMatch[1]!.trim()) {
        for (const entry of paramsMatch[1]!.split(",")) {
          const [key, raw] = entry.split(":").map((part) => part.trim());
          if (key && raw && /^-?\d+(\.\d+)?$/.test(raw)) {
            params[key] = Number(raw);
          }
        }
      }

      const depsMatch = /deps:\s*\[([^\]]*)\]/.exec(body);
      const deps = depsMatch
        ? [...depsMatch[1]!.matchAll(/"([^"]+)"/g)].map((match) => match[1]!)
        : [];

      const num = (name: string): number => {
        const match = new RegExp(`${name}:\\s*(-?\\d+(?:\\.\\d+)?)`).exec(body);
        if (!match) throw new Error(`Rule ${file}: missing "${name}"`);
        return Number(match[1]);
      };

      return {
        id: str("id"),
        impl_version: str("implVersion"),
        params,
        severity: str("severity"),
        impact: num("impact"),
        effort: num("effort"),
        deps,
        source_hash: sha256(source),
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));

  const duplicate = rules.find((rule, index) => index > 0 && rules[index - 1]!.id === rule.id);
  if (duplicate) {
    throw new Error(`Duplicate rule id: ${duplicate.id}`);
  }

  const manifestCore = {
    core_helpers_version: coreHelpersVersion,
    helpers_hash: sha256(helperHashInput),
    shared_reachable_hash: sha256(sharedHashInput),
    rules,
  };

  const manifest = {
    ...manifestCore,
    ruleset_version: sha256(stableStringify(manifestCore)),
  };

  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  process.stdout.write(
    `[manifest] rules=${rules.length} helpers=${coreHelpersVersion} ruleset=${manifest.ruleset_version.slice(0, 12)}\n`,
  );
}

build();
