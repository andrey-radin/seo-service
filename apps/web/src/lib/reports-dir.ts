import { existsSync } from "node:fs";
import path from "node:path";
import { serverEnv } from "./server-env";

/**
 * Корни отчётов. `REPORTS_DIR` относительный (по умолчанию `./data/reports`), а
 * процессы монорепо стартуют из разных cwd (`apps/web`, `apps/worker`, корень) —
 * поэтому относительный путь проверяется от каждого известного места, а не от
 * одного текущего процесса. Иначе файл, записанный worker'ом, не прошёл бы
 * проверку принадлежности в web.
 */
export function repoRootFrom(start: string = process.cwd()): string {
  let dir = path.resolve(start);
  for (;;) {
    if (existsSync(path.join(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(start);
    dir = parent;
  }
}

export function reportsRoots(): string[] {
  const dir = serverEnv().REPORTS_DIR;
  if (path.isAbsolute(dir)) return [path.resolve(dir)];
  const root = repoRootFrom();
  const bases = [process.cwd(), root, path.join(root, "apps", "web"), path.join(root, "apps", "worker")];
  return [...new Set(bases.map((base) => path.resolve(base, dir)))];
}

/** Путь отчёта внутри разрешённого корня отчётов (защита от traversal). */
export function isInsideReportsRoot(
  filePath: string,
  roots: readonly string[] = reportsRoots(),
): boolean {
  const resolved = path.resolve(filePath);
  return roots.some((root) => {
    const relative = path.relative(path.resolve(root), resolved);
    return relative.length > 0 && !relative.startsWith("..") && !path.isAbsolute(relative);
  });
}
