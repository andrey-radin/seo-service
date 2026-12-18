import { describe, expect, it } from "vitest";
import { createWebLogger } from "./logger";

function capture() {
  const lines: string[] = [];
  return { lines, sink: (line: string) => lines.push(line) };
}

describe("createWebLogger", () => {
  it("пишет валидную JSON-строку с ts/level/logger/msg", () => {
    const { lines, sink } = capture();
    const log = createWebLogger({ name: "web", sink });
    log.info("hello", { route: "/api/runs" });
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]!);
    expect(parsed.level).toBe("info");
    expect(parsed.logger).toBe("web");
    expect(parsed.msg).toBe("hello");
    expect(parsed.route).toBe("/api/runs");
    expect(typeof parsed.ts).toBe("string");
  });

  it("фильтрует уровни ниже порога", () => {
    const { lines, sink } = capture();
    const log = createWebLogger({ name: "web", level: "warn", sink });
    log.info("skip");
    log.debug("skip");
    log.warn("keep");
    log.error("keep");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]!).level).toBe("warn");
  });

  it("redactDeep вырезает секреты из полей", () => {
    const { lines, sink } = capture();
    const log = createWebLogger({ name: "web", sink });
    log.error("fail", { token: "abc123secret", nested: { password: "p" }, ok: 1 });
    const parsed = JSON.parse(lines[0]!);
    expect(JSON.stringify(parsed)).not.toContain("abc123secret");
    expect(JSON.stringify(parsed)).not.toContain('"p"');
    expect(parsed.ok).toBe(1);
  });

  it("child наследует base fields и добавляет свои", () => {
    const { lines, sink } = capture();
    const log = createWebLogger({ name: "web", fields: { service: "seo-web" }, sink });
    log.child({ requestId: "r1" }).info("x");
    const parsed = JSON.parse(lines[0]!);
    expect(parsed.service).toBe("seo-web");
    expect(parsed.requestId).toBe("r1");
  });
});
