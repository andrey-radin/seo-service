// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import ProjectRecommendationsPage from "./page";
import ProjectChatPage from "../chat/page";

const db = vi.hoisted(() => ({ recommendations: vi.fn(), positions: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: "u", workspaceId: "w", role: "user" }) }));
vi.mock("@/lib/db", () => ({ getDb: () => ({}), withWorkspace: (_id: string, fn: () => unknown) => fn() }));
vi.mock("@seo/db", () => ({
  listStrategyRecommendations: db.recommendations, listPositionSnapshots: db.positions,
  assertProjectAccess: async () => ({ name: "Проект", domain: "example.org" }), listProjectChats: async () => [],
  NotFoundError: class extends Error {},
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({}), notFound: () => { throw new Error("404"); } }));
const params = Promise.resolve({ projectId: "demo" });
const url = "https://example.org/товар?q=1&b=2";
const advice = {
  id: "a", priority: 1, title: "Проверить заголовок", rationale: "Нет H1", status: "open", type: "audit_finding",
  createdAt: new Date("2026-09-01T09:00Z"), data: { url, count: 3, rawPayload: "hidden-data" },
};
const position = (n: number) => ({
  keywordId: `k${n}`, phrase: `Запрос ${n}`, date: new Date().toISOString().slice(0, 10), engine: "yandex",
  region: "213", device: "mobile", organicPosition: n, ourUrls: [url],
});

beforeEach(() => {
  db.recommendations.mockResolvedValue([advice, { ...advice, id: "b", priority: 2, title: "Проверить текст", itemId: "item", data: {} }]);
  db.positions.mockResolvedValue([10, 11, 30, 31].map(position));
});

async function renderGrowth() {
  document.body.innerHTML = renderToStaticMarkup(await ProjectRecommendationsPage({ params }));
  return document.body;
}

it("показывает P1, позиции 11–30 и P2, сохраняя разные причины для одного адреса и ссылку без URL", async () => {
  const body = await renderGrowth();
  expect([...body.querySelectorAll("article h3")].map((node) => node.textContent)).toEqual([
    "Проверить заголовок", "Запрос 11", "Запрос 30", "Проверить текст",
  ]);
  expect(body.textContent).toContain("Нет H1");
  expect(body.textContent).toContain("01.09.2026");
  expect(body.textContent).toContain("56 дней");
  expect(body.innerHTML).not.toContain("hidden-data");
  expect(body.querySelector('a[href="/projects/demo/content/item"]')).not.toBeNull();
  const links = [...body.querySelectorAll<HTMLAnchorElement>('article a[href*="/pages?"]')];
  expect(links.map((a) => new URL(a.href).searchParams.get("url"))).toEqual([url, url, url]);
});

it("предлагает собрать данные и не создаёт пустые или чужие ссылки", async () => {
  db.recommendations.mockResolvedValue([]);
  db.positions.mockResolvedValue([{ ...position(12), ourUrls: [] }]);
  const body = await renderGrowth();
  expect(body.textContent).toContain("Открытых рекомендаций нет");
  expect(body.textContent).toContain("Мониторинг");
  expect(body.querySelector('a[href*="/pages?"]')).toBeNull();
});

it("переносит в чат только выбранный приоритет и оставляет отправку пользователю", async () => {
  const body = await renderGrowth();
  const link = body.querySelectorAll<HTMLAnchorElement>('article a[href*="/chat?"]')[1];
  expect(link?.pathname).toBe("/projects/demo/chat");
  const growth = new URL(link!.href).searchParams.get("growth");
  expect(growth).toBeTruthy();
  const chat = async () => {
    const props = { params, searchParams: Promise.resolve({ growth: growth! }) };
    document.body.innerHTML = renderToStaticMarkup(await ProjectChatPage(props));
    return document.querySelector("textarea")!.value;
  };
  expect(await chat()).toContain("Запрос 11");
  expect(document.querySelector("textarea")!.value).toContain(url);
  expect(document.body.textContent).toContain("5 кредитов");
  db.positions.mockResolvedValue([]);
  expect(await chat()).toBe("");
  expect(document.body.textContent).toContain("Приоритет больше недоступен");
});

it("сохраняет все причины после пятидесятого запроса и сотой рекомендации", async () => {
  const rows = Array.from({ length: 101 }, (_, i) => ({ ...advice, id: `r${i}`, priority: 2, title: `Задача ${i}` }));
  db.recommendations.mockResolvedValue(rows);
  db.positions.mockResolvedValue(Array.from({ length: 51 }, (_, i) => ({ ...position(12), keywordId: `w${i}` })));
  expect((await renderGrowth()).querySelectorAll("article")).toHaveLength(152);
  expect((await renderGrowth()).textContent).toContain("Задача 100");
});

it("различает материалы при одинаковом заголовке и длинной причине", async () => {
  db.recommendations.mockResolvedValue(["one", "two"].map((id) => ({ ...advice, id, itemId: id, type: "publication_failure",
    title: "Сбой публикации", rationale: "Ошибка публикации " + "а".repeat(1200), data: {} })));
  for (const growth of ["one", "two"]) {
    document.body.innerHTML = renderToStaticMarkup(await ProjectChatPage({ params, searchParams: Promise.resolve({ growth }) }));
    const question = document.querySelector("textarea")!.value;
    expect(question).toContain(`Материал ${growth}`);
    expect(question).toContain("Ошибка публикации");
    expect(question.length).toBeLessThanOrEqual(1000);
  }
});
