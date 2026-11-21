import { describe, expect, it } from "vitest";
import {
  detectCatalogDrift,
  driftNotification,
  resolveModelChoice,
  type CatalogDriftOptions,
} from "./drift";

/**
 * §9.9: drift каталога моделей. Тесты держат главное обещание: изменение
 * каталога не проходит молча. Пропала модель по умолчанию — есть рабочая
 * замена или уведомление владельцу; замена тоже исчезла — задача честно
 * останавливается, а не угадывает имя модели.
 */

const OPTIONS: CatalogDriftOptions = {
  defaultModel: "model-a",
  fallback: ["model-b", "model-c"],
};

describe("detectCatalogDrift", () => {
  it("ничего не изменилось — дрейфа нет", () => {
    const drift = detectCatalogDrift(["model-a", "model-b"], ["model-a", "model-b"], OPTIONS);
    expect(drift).toEqual({
      added: [],
      removed: [],
      defaultMissing: false,
      // `model-c` в заменах настроек, но у провайдера его нет.
      fallbackMissing: ["model-c"],
      effectiveFallback: ["model-b"],
      needsFallback: false,
      blocked: false,
    });
  });

  it("новая модель — это added, но не повод переключаться", () => {
    const drift = detectCatalogDrift(["model-a"], ["model-a", "model-d"], OPTIONS);
    expect(drift.added).toEqual(["model-d"]);
    expect(drift.removed).toEqual([]);
    expect(drift.needsFallback).toBe(false);
  });

  it("модель по умолчанию исчезла, замена есть — нужен fallback, но не блокировка", () => {
    const drift = detectCatalogDrift(["model-a", "model-b"], ["model-b"], OPTIONS);
    expect(drift.defaultMissing).toBe(true);
    expect(drift.needsFallback).toBe(true);
    expect(drift.effectiveFallback).toEqual(["model-b"]);
    expect(drift.blocked).toBe(false);
  });

  it("модель по умолчанию и все замены исчезли — blocked", () => {
    const drift = detectCatalogDrift(["model-a", "model-b", "model-c"], ["model-x"], OPTIONS);
    expect(drift.removed).toEqual(["model-a", "model-b", "model-c"]);
    expect(drift.fallbackMissing).toEqual(["model-b", "model-c"]);
    expect(drift.effectiveFallback).toEqual([]);
    expect(drift.blocked).toBe(true);
  });

  it("порядок замен сохраняется (важен приоритет)", () => {
    const drift = detectCatalogDrift(
      [],
      ["model-c", "model-b", "model-a"],
      { defaultModel: "model-a", fallback: ["model-c", "model-b"] },
    );
    expect(drift.effectiveFallback).toEqual(["model-c", "model-b"]);
  });

  it("дубли и порядок входа не влияют на множества", () => {
    const drift = detectCatalogDrift(
      ["model-a", "model-a", "model-b"],
      ["model-b", "model-b", "model-a"],
      OPTIONS,
    );
    expect(drift.added).toEqual([]);
    expect(drift.removed).toEqual([]);
  });

  it("пустой каталог провайдера — всё исчезло", () => {
    const drift = detectCatalogDrift(["model-a", "model-b"], [], OPTIONS);
    expect(drift.removed).toEqual(["model-a", "model-b"]);
    expect(drift.defaultMissing).toBe(true);
    expect(drift.blocked).toBe(true);
  });

  it("без настроенных замен — исчезновение модели по умолчанию сразу blocked", () => {
    const drift = detectCatalogDrift(["model-a"], ["model-z"], { defaultModel: "model-a" });
    expect(drift.effectiveFallback).toEqual([]);
    expect(drift.blocked).toBe(true);
  });
});

describe("driftNotification", () => {
  it("безобидный дрейф не создаёт уведомления", () => {
    const drift = detectCatalogDrift(["model-a"], ["model-a", "model-d"], OPTIONS);
    expect(driftNotification(drift, OPTIONS)).toBeNull();
  });

  it("исчезновение модели по умолчанию — warning с actionRequired", () => {
    const drift = detectCatalogDrift(["model-a"], ["model-b"], OPTIONS);
    const notification = driftNotification(drift, OPTIONS);
    expect(notification).toMatchObject({
      kind: "model_drift",
      severity: "warning",
      actionRequired: true,
      entityType: "llm_model",
      entityId: "model-a",
    });
    expect(notification?.bodyRu).toContain("model-a");
    expect(notification?.bodyRu).toContain("model-b");
  });

  it("если замен нет — в тексте прямо сказано, что инструменты остановятся", () => {
    const drift = detectCatalogDrift(["model-a"], [], { defaultModel: "model-a" });
    const notification = driftNotification(drift, { defaultModel: "model-a" });
    expect(notification?.bodyRu).toContain("остановятся");
  });

  it("упоминает исчезнувшие и появившиеся модели", () => {
    const drift = detectCatalogDrift(["model-a", "old-1"], ["model-new"], OPTIONS);
    const notification = driftNotification(drift, OPTIONS);
    expect(notification?.bodyRu).toContain("old-1");
    expect(notification?.bodyRu).toContain("model-new");
  });
});

describe("resolveModelChoice", () => {
  it("предпочтительная модель доступна — берётся она", () => {
    const drift = detectCatalogDrift(["model-a", "model-b"], ["model-a", "model-b"], OPTIONS);
    expect(resolveModelChoice("model-b", drift, "model-a")).toBe("model-b");
  });

  it("предпочтительная модель исчезла — берётся первая доступная замена", () => {
    const drift = detectCatalogDrift(["model-a", "model-b", "model-c"], ["model-b", "model-c"], OPTIONS);
    expect(resolveModelChoice("model-a", drift, "model-a")).toBe("model-b");
  });

  it("предпочтительная модель не задана — замена, затем модель по умолчанию", () => {
    const withFallback = detectCatalogDrift(["model-a", "model-b"], ["model-a", "model-b"], OPTIONS);
    expect(resolveModelChoice(null, withFallback, "model-a")).toBe("model-b");

    const noFallback = detectCatalogDrift(["model-a"], ["model-a"], { defaultModel: "model-a" });
    expect(resolveModelChoice(null, noFallback, "model-a")).toBe("model-a");
  });

  it("ничего не доступно — null, а не выдуманное имя", () => {
    const drift = detectCatalogDrift(["model-a", "model-b"], [], OPTIONS);
    expect(resolveModelChoice("model-a", drift, "model-a")).toBeNull();
  });

  it("предпочтение вне known-removed возвращается как есть (валидирует вызывающий)", () => {
    // `resolveModelChoice` знает только про исчезнувшие модели. Если настройка
    // ссылается на модель, которой не было в прошлом каталоге, решать, валидна
    // ли она, должен вызывающий по актуальному списку.
    const drift = detectCatalogDrift(["model-a"], ["model-a"], OPTIONS);
    expect(resolveModelChoice("custom", drift, "model-a")).toBe("custom");
  });
});
