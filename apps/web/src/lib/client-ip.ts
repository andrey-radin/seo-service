/** Лучший доступный IP клиента для audit_log (без секретов, только для журнала). */
export function clientIpFromHeader(request: Request | Headers): string | null {
  const headers = request instanceof Headers ? request : request.headers;
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]!.trim() || null;
  return headers.get("x-real-ip");
}
