import { describe, expect, it } from "vitest";
import { buildSiteTree, type SiteStructurePageInput } from "./site-structure";

function page(url: string, finalUrl: string | null = null, status = 200): SiteStructurePageInput {
  return { url, finalUrl, status };
}

describe("buildSiteTree", () => {
  it("строит дерево по папкам и считает страницы поддерева", () => {
    const report = buildSiteTree([
      page("https://site.test/"),
      page("https://site.test/docs", "https://site.test/docs/"),
      page("https://site.test/docs/guide"),
      page("https://site.test/docs/guide?x=1"),
      page("https://site.test/blog/post"),
    ]);

    expect(report.origin).toBe("https://site.test");
    expect(report.urlCount).toBe(5);
    expect(report.maxDepth).toBe(2);
    expect(report.folderCount).toBe(3);

    const root = report.tree;
    expect(root.path).toBe("/");
    expect(root.ownPages).toBe(1);
    expect(root.pageCount).toBe(5);
    expect(root.children.map((node) => node.name)).toEqual(["blog", "docs"]);

    const docs = root.children[1];
    expect(docs?.path).toBe("/docs");
    expect(docs?.ownPages).toBe(1);
    expect(docs?.pageCount).toBe(3);
    expect(docs?.pageUrl).toBe("https://site.test/docs/");

    const guide = docs?.children[0];
    expect(guide?.path).toBe("/docs/guide");
    expect(guide?.ownPages).toBe(2);
    expect(guide?.pageUrl).toBe("https://site.test/docs/guide");
    expect(guide?.children).toEqual([]);
  });

  it("query-варианты не плодят ветки: один узел, ownPages считает URL", () => {
    const report = buildSiteTree([
      page("https://site.test/a?x=1"),
      page("https://site.test/a?x=2"),
      page("https://site.test/a"),
    ]);

    const node = report.tree.children[0];
    expect(node?.path).toBe("/a");
    expect(node?.ownPages).toBe(3);
    expect(node?.pageCount).toBe(3);
    expect(report.folderCount).toBe(1); // только корень
  });

  it("папки без своей страницы остаются папками", () => {
    const report = buildSiteTree([page("https://site.test/a/b/c")]);
    const a = report.tree.children[0];
    const b = a?.children[0];
    const c = b?.children[0];
    expect(a?.pageUrl).toBeNull();
    expect(b?.pageUrl).toBeNull();
    expect(c?.pageUrl).toBe("https://site.test/a/b/c");
    expect(report.folderCount).toBe(3); // "/", a, b
  });

  it("битый URL не ломает отчёт", () => {
    const report = buildSiteTree([page("не-url")]);
    expect(report.origin).toBeNull();
    expect(report.urlCount).toBe(1);
    expect(report.tree.ownPages).toBe(1);
  });

  it("пустой краул — пустое дерево, а не выдуманный корень с данными", () => {
    const report = buildSiteTree([]);
    expect(report).toMatchObject({
      origin: null,
      urlCount: 0,
      folderCount: 0,
      maxDepth: 0,
    });
    expect(report.tree.children).toEqual([]);
  });
});
