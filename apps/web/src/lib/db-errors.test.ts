import { describe, expect, it } from "vitest";
import { databaseErrorCode, isDatabaseSchemaError } from "./db-errors";

describe("database schema error detection", () => {
  it("finds PostgreSQL codes through nested driver causes", () => {
    const error = { message: "query failed", cause: { code: "42703" } };
    expect(databaseErrorCode(error)).toBe("42703");
    expect(isDatabaseSchemaError(error)).toBe(true);
  });

  it("does not classify unrelated failures as schema drift", () => {
    expect(isDatabaseSchemaError(new Error("network down"))).toBe(false);
    expect(isDatabaseSchemaError({ code: "23505" })).toBe(false);
  });
});
