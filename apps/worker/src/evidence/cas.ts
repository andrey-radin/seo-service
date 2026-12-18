import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { gzipSync } from "node:zlib";

/**
 * Content-addressed storage для evidence (§7.2).
 *
 * sha256 считается по исходным (не сжатым) байтам, поэтому один и тот же HTML
 * даёт один и тот же ключ независимо от gzip-обёртки. Файл пишется атомарно
 * (tmp + rename) и не перезаписывается, если уже существует: контент с тем же
 * sha по определению тот же.
 */

export interface CasObject {
  sha256: string;
  /** Размер сохранённых байт (для gzip — уже сжатых). */
  size: number;
  /** Путь относительно корня CAS: `ab/abcdef….json.gz`. */
  path: string;
  /** Файл уже был на диске — запись не выполнялась. */
  reused: boolean;
}

export function sha256Of(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

export function evidenceRelPath(sha256: string, ext: string, gzip: boolean): string {
  return `${sha256.slice(0, 2)}/${sha256}.${ext}${gzip ? ".gz" : ""}`;
}

export interface EvidenceCas {
  readonly root: string;
  put(
    content: Buffer | string,
    options: { ext: string; gzip?: boolean },
  ): CasObject;
  /** Абсолютный путь по относительному пути из БД (повторная валидация: без `..`). */
  locate(relPath: string): string;
}

let tmpCounter = 0;

export function createEvidenceCas(root: string): EvidenceCas {
  const base = resolve(root);

  const locate = (relPath: string): string => {
    const target = resolve(base, relPath);
    const rel = relative(base, target);
    if (rel.length === 0 || rel.startsWith("..") || isAbsolute(rel)) {
      throw new Error(`evidence: путь ${relPath} выходит за пределы ${base}`);
    }
    return target;
  };

  return {
    root: base,

    put(content, options) {
      const raw = typeof content === "string" ? Buffer.from(content, "utf8") : content;
      const sha256 = sha256Of(raw);
      const gzip = options.gzip ?? true;
      const stored = gzip ? gzipSync(raw) : raw;
      const relPath = evidenceRelPath(sha256, options.ext, gzip);
      const target = locate(relPath);

      if (existsSync(target)) {
        return { sha256, size: stored.length, path: relPath, reused: true };
      }

      mkdirSync(dirname(target), { recursive: true });
      tmpCounter += 1;
      const tmp = join(dirname(target), `.${sha256}.${process.pid}.${tmpCounter}.tmp`);
      writeFileSync(tmp, stored);
      renameSync(tmp, target);
      return { sha256, size: stored.length, path: relPath, reused: false };
    },

    locate,
  };
}
