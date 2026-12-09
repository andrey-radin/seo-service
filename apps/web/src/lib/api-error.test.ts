import { describe, expect, it, vi } from "vitest";
import { NotFoundError, ForbiddenError } from "@seo/db";
import { z } from "zod";
import { uiApiError, withUiApiError } from "./api-error";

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

describe("withUiApiError", () => {
  it("пробрасывает успешный ответ handler'а", async () => {
    const handler = withUiApiError("GET /x", async () =>
      Response.json({ ok: true }),
    );
    const res = await handler(new Request("http://localhost/x"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("ловит исключение handler'а → 500 internal + лог", async () => {
    const handler = withUiApiError("GET /x", async () => {
      throw new Error("boom");
    });
    const res = await handler(new Request("http://localhost/x"));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "internal" });
    expect(logRequestError).toHaveBeenCalled();
  });

  it("сохраняет второй аргумент (params context)", async () => {
    const handler = withUiApiError(
      "GET /x/[id]",
      async (_request: Request, ctx: { params: Promise<{ id: string }> }) => {
        const { id } = await ctx.params;
        return Response.json({ id });
      },
    );
    const res = await handler(new Request("http://localhost/x/1"), {
      params: Promise.resolve({ id: "1" }),
    });
    expect(await res.json()).toEqual({ id: "1" });
  });
});
