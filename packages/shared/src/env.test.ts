import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  DEPLOYMENT_ONLY_ENV_KEYS,
  defaultDotEnvPaths,
  loadDotEnv,
  loadRuntimeDotEnv,
  parseEnv,
} from "./env";

const created: string[] = [];
const touched: string[] = [];

function makeEnvFile(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), "seo-env-"));
  created.push(dir);
  const file = join(dir, ".env");
  writeFileSync(file, content, "utf8");
  return file;
}

function setEnv(key: string, value: string | undefined): void {
  touched.push(key);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

afterEach(() => {
  for (const key of touched.splice(0)) delete process.env[key];
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("loadDotEnv", () => {
  it("загружает переменные, снимает кавычки, пропускает комментарии", () => {
    const file = makeEnvFile(
      [
        "# комментарий",
        "",
        "SEO_TEST_PLAIN=value",
        'SEO_TEST_QUOTED="quoted value"',
        "SEO_TEST_SINGLE='single'",
        "SEO_TEST_EQ=a=b=c",
        "не-переменная",
      ].join("\n"),
    );
    setEnv("SEO_TEST_PLAIN", undefined);
    setEnv("SEO_TEST_QUOTED", undefined);
    setEnv("SEO_TEST_SINGLE", undefined);
    setEnv("SEO_TEST_EQ", undefined);

    const loaded = loadDotEnv([file]);
    expect(loaded).toEqual([file]);
    expect(process.env.SEO_TEST_PLAIN).toBe("value");
    expect(process.env.SEO_TEST_QUOTED).toBe("quoted value");
    expect(process.env.SEO_TEST_SINGLE).toBe("single");
    expect(process.env.SEO_TEST_EQ).toBe("a=b=c");
  });

  it("не перетирает уже заданное окружение", () => {
    const file = makeEnvFile("SEO_TEST_PRECEDENCE=from-file");
    setEnv("SEO_TEST_PRECEDENCE", "from-process");
    loadDotEnv([file]);
    expect(process.env.SEO_TEST_PRECEDENCE).toBe("from-process");
  });

  it("не загружает migration/admin credentials в runtime-процесс", () => {
    const file = makeEnvFile([
      "SEO_TEST_RUNTIME=loaded",
      ...DEPLOYMENT_ONLY_ENV_KEYS.map((key) => `${key}=postgres://privileged/db`),
    ].join("\n"));
    setEnv("SEO_TEST_RUNTIME", undefined);
    for (const key of DEPLOYMENT_ONLY_ENV_KEYS) setEnv(key, undefined);

    expect(loadRuntimeDotEnv([file])).toEqual([file]);

    expect(process.env.SEO_TEST_RUNTIME).toBe("loaded");
    for (const key of DEPLOYMENT_ONLY_ENV_KEYS) expect(process.env[key]).toBeUndefined();
  });

  it("отсутствующие файлы игнорируются", () => {
    expect(loadDotEnv(["Z:\\definitely\\missing\\.env"])).toEqual([]);
  });
});

describe("defaultDotEnvPaths", () => {
  it("ищет .env в cwd, на два и на один уровень выше", () => {
    const cwd = resolve("/repo/apps/web");
    const paths = defaultDotEnvPaths(cwd);
    expect(paths).toContain(join(cwd, ".env"));
    expect(paths).toContain(join(resolve("/repo"), ".env"));
    expect(paths).toContain(join(resolve("/repo/apps"), ".env"));
  });
});

describe("runtime credential boundary", () => {
  it("rejects inherited deployment-only credentials instead of silently ignoring them", () => {
    expect(() => parseEnv({
      DATABASE_URL: "postgres://runtime/db",
      DEPLOYMENT_ADMIN_DATABASE_URL: "postgres://admin/db",
    })).toThrow(/DEPLOYMENT_ADMIN_DATABASE_URL.*runtime/);
  });
});

describe("parseEnv: LLM-адаптер A", () => {
  it("LLM_* опциональны и не ломают разбор", () => {
    const env = parseEnv({
      DATABASE_URL: "postgres://seo:seo@127.0.0.1:5432/seo_service",
    } as NodeJS.ProcessEnv);
    expect(env.LLM_BASE_URL).toBeUndefined();
    expect(env.LLM_SUPPORTS_JSON_SCHEMA).toBe(false);
    expect(env.LLM_TIMEOUT_MS).toBe(60_000);
    expect(env.AUTH_TRUSTED_ORIGINS).toBeUndefined();
  });

  it("принимает LLM_BASE_URL, модель и флаги", () => {
    const env = parseEnv({
      DATABASE_URL: "postgres://seo:seo@127.0.0.1:5432/seo_service",
      LLM_BASE_URL: "https://plusvibeapi.ru/v1",
      LLM_MODEL: "deepseek-v4.1-flash",
      LLM_SUPPORTS_JSON_SCHEMA: "1",
      LLM_PRICE_INPUT_PER_1M: "0.5",
      AUTH_TRUSTED_ORIGINS: "http://192.168.1.193:3000",
    } as NodeJS.ProcessEnv);
    expect(env.LLM_BASE_URL).toBe("https://plusvibeapi.ru/v1");
    expect(env.LLM_SUPPORTS_JSON_SCHEMA).toBe(true);
    expect(env.LLM_PRICE_INPUT_PER_1M).toBe(0.5);
    expect(env.AUTH_TRUSTED_ORIGINS).toBe("http://192.168.1.193:3000");
  });

  it("секрет короче 32 символов отклоняется", () => {
    expect(() =>
      parseEnv({
        DATABASE_URL: "postgres://seo:seo@127.0.0.1:5432/seo_service",
        BETTER_AUTH_SECRET: "short",
      } as NodeJS.ProcessEnv),
    ).toThrow(/BETTER_AUTH_SECRET/);
  });
});

describe("parseEnv: browser-метод SERP (GAP-02)", () => {
  it("по умолчанию выключен — без Chrome на машине включать нельзя", () => {
    const env = parseEnv({
      DATABASE_URL: "postgres://seo:seo@127.0.0.1:5432/seo_service",
    } as NodeJS.ProcessEnv);
    expect(env.SERP_BROWSER_ENABLED).toBe(false);
    expect(env.SERP_PACING_MS).toBe(3_000);
  });

  it("принимает 1/true и свой pacing", () => {
    for (const flag of ["1", "true"]) {
      expect(parseEnv({
        DATABASE_URL: "postgres://seo:seo@127.0.0.1:5432/seo_service",
        SERP_BROWSER_ENABLED: flag,
        SERP_PACING_MS: "1500",
      } as NodeJS.ProcessEnv).SERP_BROWSER_ENABLED).toBe(true);
    }
    expect(parseEnv({
      DATABASE_URL: "postgres://seo:seo@127.0.0.1:5432/seo_service",
      SERP_BROWSER_ENABLED: "0",
    } as NodeJS.ProcessEnv).SERP_BROWSER_ENABLED).toBe(false);
  });
});
