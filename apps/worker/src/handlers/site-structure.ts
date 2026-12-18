/**
 * F-T1-11 «Структура сайта»: древо по результатам краула. Своей таблицы §5.2
 * у tool-результата нет, поэтому отчёт целиком живёт в runs.manifest.siteStructure.
 *
 * Дерево строится по pathname, без query/fragment: страницы с разными
 * параметрами — это одна ветка, но `ownPages` честно показывает, сколько
 * URL пришлось на узел (`pageUrl` — первый из них).
 */

export interface SiteStructurePageInput {
  url: string;
  finalUrl: string | null;
  status: number | null;
}

export interface SiteTreeNode {
  /** Сегмент пути; "/" только у корня. */
  name: string;
  /** Путь без хвостового слэша (у корня — "/"). */
  path: string;
  depth: number;
  /** Сколько URL краула указывают ровно на этот узел (query-варианты). */
  ownPages: number;
  /** Сколько страниц в поддереве, включая сам узел. */
  pageCount: number;
  /** URL первой страницы узла; null — узел существует только как папка. */
  pageUrl: string | null;
  status: number | null;
  children: SiteTreeNode[];
}

export interface SiteStructureReport {
  origin: string | null;
  /** Всего страниц в крауле. */
  urlCount: number;
  /** Узлы, у которых есть дочерние ветки. */
  folderCount: number;
  maxDepth: number;
  checkedAt: string;
  tree: SiteTreeNode;
}

interface MutableNode extends Omit<SiteTreeNode, "children"> {
  children: MutableNode[];
  childIndex: Map<string, MutableNode>;
}

function createNode(name: string, path: string, depth: number): MutableNode {
  return {
    name,
    path,
    depth,
    ownPages: 0,
    pageCount: 0,
    pageUrl: null,
    status: null,
    children: [],
    childIndex: new Map(),
  };
}

function pathSegments(rawUrl: string): string[] {
  let pathname: string;
  try {
    pathname = new URL(rawUrl).pathname;
  } catch {
    return [];
  }
  return pathname
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
}

export function buildSiteTree(pages: readonly SiteStructurePageInput[]): SiteStructureReport {
  const root = createNode("/", "/", 0);
  let origin: string | null = null;

  for (const page of pages) {
    const url = page.finalUrl ?? page.url;
    if (!origin) {
      try {
        origin = new URL(url).origin;
      } catch {
        origin = null;
      }
    }

    let node = root;
    node.pageCount += 1;
    for (const segment of pathSegments(url)) {
      let child = node.childIndex.get(segment);
      if (!child) {
        const path = node.path === "/" ? `/${segment}` : `${node.path}/${segment}`;
        child = createNode(segment, path, node.depth + 1);
        node.childIndex.set(segment, child);
        node.children.push(child);
      }
      child.pageCount += 1;
      node = child;
    }
    node.ownPages += 1;
    if (node.pageUrl === null) {
      node.pageUrl = url;
      node.status = page.status;
    }
  }

  let folderCount = 0;
  let maxDepth = 0;

  const finalize = (node: MutableNode): SiteTreeNode => {
    if (node.children.length > 0) folderCount += 1;
    if (node.depth > maxDepth) maxDepth = node.depth;
    const children = node.children
      .map(finalize)
      .sort((left, right) =>
        left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
      );
    return {
      name: node.name,
      path: node.path,
      depth: node.depth,
      ownPages: node.ownPages,
      pageCount: node.pageCount,
      pageUrl: node.pageUrl,
      status: node.status,
      children,
    };
  };

  const tree = finalize(root);

  return {
    origin,
    urlCount: pages.length,
    folderCount,
    maxDepth,
    checkedAt: new Date().toISOString(),
    tree,
  };
}
