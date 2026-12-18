import type { ContentArticle, ContentSource } from "./contracts";

function mdxText(value: string): string {
  // MDX interprets braces and raw HTML. Content is data, never executable MDX.
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\{/g, "&#123;")
    .replace(/\}/g, "&#125;");
}

function yamlString(value: string): string {
  return JSON.stringify(value);
}

function markdownSourceUrl(value: string): string {
  return new URL(value).toString().replace(/\(/g, "%28").replace(/\)/g, "%29");
}

export function articleToMdx(
  article: ContentArticle,
  sources: readonly ContentSource[],
  options: { publishedAt?: string; canonicalUrl?: string } = {},
): string {
  const sourceById = new Map(sources.map((source) => [source.id, source]));
  const frontmatter = [
    "---",
    `title: ${yamlString(article.title)}`,
    `slug: ${yamlString(article.slug)}`,
    `description: ${yamlString(article.metaDescription)}`,
    `draft: false`,
    ...(options.publishedAt ? `date: ${yamlString(options.publishedAt)}` : []),
    ...(options.canonicalUrl ? `canonical: ${yamlString(options.canonicalUrl)}` : []),
    `sources: ${sources.length === 0 ? "[]" : "\n" + sources.map((source) => `  - id: ${yamlString(source.id)}\n    title: ${yamlString(source.title)}\n    url: ${yamlString(source.url)}`).join("\n")}`,
    "---",
    "",
  ];
  const body = [
    `# ${mdxText(article.title)}`,
    "",
    mdxText(article.intro),
    "",
    ...article.sections.flatMap((section) => [
      `${"#".repeat(section.level)} ${mdxText(section.heading)}`,
      "",
      ...section.paragraphs.flatMap((paragraph) => [mdxText(paragraph), ""]),
      ...section.bullets.map((bullet) => `- ${mdxText(bullet)}`),
      ...(section.bullets.length > 0 ? [""] : []),
    ]),
    ...(article.faq.length > 0 ? ["## FAQ", "", ...article.faq.flatMap((item) => [
      `### ${mdxText(item.question)}`,
      "",
      mdxText(item.answer),
      "",
    ])] : []),
    ...(article.cta ? ["---", "", mdxText(article.cta), ""] : []),
    ...(article.citations.length > 0 ? ["## Источники", "", ...article.citations.flatMap((citation) => [
      `- ${mdxText(citation.claim)}`,
      ...citation.sourceIds.flatMap((sourceId) => {
        const source = sourceById.get(sourceId);
        return source ? [`  - [${mdxText(source.title)}](${markdownSourceUrl(source.url)})`] : [];
      }),
    ]), ""] : []),
  ];
  return [...frontmatter, ...body].join("\n").trimEnd() + "\n";
}
