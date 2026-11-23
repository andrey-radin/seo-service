/** Разбор `Authorization` (§26 F6): только Bearer, без Basic/Query-секретов. */
export function parseBearerToken(header: string | null): string | null {
  if (!header) return null;
  const match = /^Bearer[ \t]+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}
