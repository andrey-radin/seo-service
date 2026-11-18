import { realpathSync } from "node:fs";
import { relative, resolve, sep } from "node:path";

/**
 * Защита от path-traversal: возвращает канонический путь rel внутри root или null.
 * Порт донорского lib/security.ts (seo-center, SHA 459da797..), часть safePath.
 * См. THIRD_PARTY_NOTICES.md.
 *
 * Candidate должен существовать и не быть симлинком вне root (realpath-сверка).
 */

export function safePath(root: string, rel: string): string | null {
  try {
    const canonicalRoot = realpathSync(root);
    const candidate = resolve(canonicalRoot, rel);
    const lexicalRelative = relative(canonicalRoot, candidate);
    if (
      !lexicalRelative ||
      lexicalRelative === ".." ||
      lexicalRelative.startsWith(`..${sep}`) ||
      lexicalRelative.startsWith(`.${sep}`)
    ) {
      return null;
    }
    const canonicalCandidate = realpathSync(candidate);
    if (canonicalCandidate !== candidate) return null;
    const canonicalRelative = relative(canonicalRoot, canonicalCandidate);
    if (canonicalRelative === ".." || canonicalRelative.startsWith(`..${sep}`)) return null;
    return canonicalCandidate;
  } catch {
    return null;
  }
}
