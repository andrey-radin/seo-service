import Link from "next/link";
import type { Route } from "next";
import { isPageUrl } from "@/lib/page-audit";

export default function PageCardLink({ projectId, url, external }: {
  projectId: string;
  url: string;
  external?: boolean;
}) {
  if (!isPageUrl(url)) return url;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3">
      <Link
        href={`/projects/${projectId}/pages?url=${encodeURIComponent(url)}` as Route}
        prefetch={false}
        className="min-w-0 py-1"
      >
        <span className="wrap-anywhere text-success underline underline-offset-2">{url}</span>
      </Link>
      {external && (
        <a href={url} target="_blank" rel="noreferrer" aria-label={`Открыть на сайте ${url}`}
          className="shrink-0 py-1 hover:underline">На сайт ↗</a>
      )}
    </div>
  );
}
