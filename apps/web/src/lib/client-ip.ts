/** Лучший доступный IP клиента для audit_log (без секретов, только для журнала). */
export function clientIpFromHeader(request: Request): string | null {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]!.trim() || null;
  return request.headers.get("x-real-ip");
}
