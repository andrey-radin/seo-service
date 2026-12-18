import { expect, it } from "vitest";
import { comparePageFindings, isPageUrl } from "./page-audit";

const missing = { ruleId: "title_missing", severity: "critical" };
const previous = { page: null, findings: [missing] };
const checked = { status: 200, meta: { checkedRuleIds: ["title_missing"], truncated: false, bytes: 120 } };

it.each([
  ["страницу пропустили", null],
  ["правило не выполнялось", { status: 200, meta: { ...checked.meta, checkedRuleIds: ["h1_missing"] } }],
  ["старый обход без списка проверок", { status: 200, meta: { truncated: false, bytes: 120, title: "Главная" } }],
  ["ответ HTTP 200 пуст", { status: 200, meta: { ...checked.meta, bytes: 0 } }],
  ["размер ответа неизвестен", { status: 200, meta: { checkedRuleIds: ["title_missing"], truncated: false } }],
  ["некорректный размер ответа", { status: 200, meta: { ...checked.meta, bytes: -1 } }],
  ["пустой ответ", { ...checked, status: 204 }],
  ["ответ без содержимого", { ...checked, status: 205 }],
  ["частичный ответ", { ...checked, status: 206 }],
  ["ошибка сервера", { ...checked, status: 503 }],
  ["ответ обрезан", { status: 200, meta: { ...checked.meta, truncated: true } }],
] as const)("не подтверждает исправление, если %s", (_, page) => {
  expect(comparePageFindings({ page, findings: [] }, previous)).toEqual([{ ...missing, state: "unconfirmed" }]);
});

it("подтверждает только выполненное правило без находки, различает повтор и первое наблюдение", () => {
  const other = { ruleId: "canonical_missing", severity: "warning" };
  const current = { page: checked, findings: [other, other] };
  expect(comparePageFindings(current, previous)).toEqual([
    { ...other, state: "found" }, { ...missing, state: "fixed" },
  ]);
  expect(comparePageFindings(current)).toEqual([{ ...other, state: "found" }]);
  expect(comparePageFindings(current, current)).toEqual([{ ...other, state: "repeated" }]);
  expect(comparePageFindings(undefined)).toEqual([]);
});

it("при нескольких находках одного правила сохраняет наибольшую важность", () => {
  expect(comparePageFindings({ page: null, findings: [missing, { ...missing, severity: "info" }] })).toEqual([
    { ...missing, state: "found" },
  ]);
});

it("принимает один абсолютный HTTP(S)-адрес без данных входа", () => {
  expect(isPageUrl("https://example.org/статья?q=1&n=2#h1")).toBe(true);
  expect(isPageUrl("http://example.org/")).toBe(true);
  for (const url of [undefined, ["https://example.org/"], "", "/path", "javascript:void(0)", "https://user@example.org/", "https://example.org/\0"]) {
    expect(isPageUrl(url)).toBe(false);
  }
});
