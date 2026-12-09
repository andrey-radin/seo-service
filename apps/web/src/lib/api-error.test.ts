import { describe, expect, it, vi } from "vitest";
import { NotFoundError, ForbiddenError } from "@seo/db";
import { z } from "zod";
import { uiApiError } from "./api-error";

vi.mock("./logger", () => ({
  logRequestError: vi.fn(),
}));
import { logRequestError } from "./logger";

const request = new Request("http://localhost/api/runs", { method: "POST" });

describe("uiApiError", () => {
  it("NotFoundError → 404 not_found", async () => {
    const res = uiApiError(new NotFoundError("run"), { route: "POST /api/runs", request });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("ForbiddenError → 403 forbidden", async () => {
    const res = uiApiError(new ForbiddenError("no"), { route: "x", request });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });

  it("ZodError → 400 validation + issues", async () => {
    const schema = z.object({ a: z.string() });
    const parsed = schema.safeParse({ a: 1 });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    const res = uiApiError(parsed.error, { route: "x", request });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: unknown[] };
    expect(body.error).toBe("validation");
    expect(body.issues.length).toBeGreaterThan(0);
  });

  it("неизвестная ошибка → 500 internal + logRequestError", async () => {
    const res = uiApiError(new Error("boom"), { route: "POST /api/runs", request });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "internal" });
    expect(logRequestError).toHaveBeenCalledOnce();
  });
});
