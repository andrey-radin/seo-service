import { z } from "zod";

/**
 * §26 (F6): пагинация REST API v1. Жёсткий максимум 100 — защита от
 * «отдай все 10k строк одним ответом».
 */

export const API_PAGE_MAX = 100;
export const API_PAGE_DEFAULT = 20;

export const paginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(API_PAGE_MAX).default(API_PAGE_DEFAULT),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

export interface Pagination {
  limit: number;
  offset: number;
}

export function parsePagination(url: URL): Pagination | null {
  const parsed = paginationSchema.safeParse({
    limit: url.searchParams.get("limit") ?? undefined,
    offset: url.searchParams.get("offset") ?? undefined,
  });
  return parsed.success ? parsed.data : null;
}
