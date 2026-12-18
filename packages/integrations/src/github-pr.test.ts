import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import * as github from "./github-pr";
import { createGithubPullRequest, GithubPrError, normalizeGithubContentPath } from "./github-pr";
import type { FetchLike } from "./http";
import type { GithubPrOptions } from "./github-pr";

const PUBLICATION_ID = "11111111-1111-4111-8111-111111111111";
const BRANCH = `seo/content-${PUBLICATION_ID}`;
const input = {
  files: [{ path: "content/articles/test.mdx", content: "# Test" }],
  commitMessage: "content: test",
  title: "Content: test",
  body: "Generated article",
  publicationId: PUBLICATION_ID,
};
const options = {
  token: "secret-token",
  repository: "owner/site",
  baseBranch: "main",
  contentPath: "content/articles",
};

function response(status: number, json: unknown): Response {
  return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
}

function pull(number = 42, state = "open") {
  return {
    number,
    html_url: `https://github.test/owner/site/pull/${number}`,
    state,
    head: { ref: BRANCH },
    base: { ref: "main" },
  };
}

function blobSha(content: string): string {
  const bytes = Buffer.from(content, "utf8");
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

function serveExistingBranch(fetchImpl: FetchLike, commitSha = "commit-sha", content = input.files[0]!.content): void {
  const mock = vi.mocked(fetchImpl);
  const original = mock.getMockImplementation();
  mock.mockImplementation(async (url, init) => {
    const path = new URL(url).pathname;
    if (path.endsWith(`/git/ref/heads/${encodeURIComponent(BRANCH)}`)) return response(200, { object: { sha: commitSha } });
    if (path.endsWith(`/git/commits/${commitSha}`)) return response(200, { tree: { sha: "existing-tree" } });
    if (path.endsWith("/git/trees/existing-tree")) {
      return response(200, {
        truncated: false,
        tree: [{ path: input.files[0]!.path, mode: "100644", type: "blob", sha: blobSha(content) }],
      });
    }
    if (original) return original(url, init);
    throw new Error(`Unexpected request ${path}`);
  });
}

describe("GitHub PR publication", () => {
  it("создаёт ветку и PR, но никогда не мутирует base branch", async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    const fetchImpl: FetchLike = vi.fn(async (url, init) => {
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      calls.push({ url, method, body });
      const path = new URL(url).pathname;
      if (path.endsWith("/pulls") && method === "GET") return response(200, []);
      if (path.endsWith(`/git/ref/heads/${encodeURIComponent(BRANCH)}`) && method === "GET") return response(404, { message: "Not Found" });
      if (path.endsWith("/git/ref/heads/main")) return response(200, { object: { sha: "base-sha" } });
      if (path.endsWith("/git/commits/base-sha")) return response(200, { tree: { sha: "base-tree" } });
      if (path.endsWith("/git/blobs")) return response(201, { sha: "blob-sha" });
      if (path.endsWith("/git/trees")) return response(201, { sha: "new-tree" });
      if (path.endsWith("/git/commits")) return response(201, { sha: "commit-sha" });
      if (path.endsWith("/git/refs")) return response(201, { ref: `refs/heads/${BRANCH}` });
      if (path.endsWith("/pulls") && method === "POST") return response(201, pull());
      throw new Error(`Unexpected request ${method} ${path}`);
    });

    const result = await createGithubPullRequest(input, { ...options, fetchImpl });
    expect(result).toMatchObject({ branch: BRANCH, prNumber: 42, commitSha: "commit-sha" });
    const mutations = calls.filter((call) => !["GET", "HEAD", "OPTIONS"].includes(call.method));
    expect(mutations.some((call) => call.url.includes("/git/ref/heads/main") || call.url.includes("/git/refs/heads/main"))).toBe(false);
    expect(mutations.filter((call) => call.url.endsWith("/git/refs")).map((call) => call.body)).toEqual([
      { ref: `refs/heads/${BRANCH}`, sha: "commit-sha" },
    ]);
    expect(fetchImpl).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      headers: expect.objectContaining({ authorization: "Bearer secret-token" }),
    }));
  });

  it("повтор после потерянного ответа проверяет существующий PR и точное содержимое ветки", async () => {
    const fetchImpl: FetchLike = vi.fn(async (url) => {
      const path = new URL(url).pathname;
      if (path.endsWith("/pulls")) return response(200, [pull()]);
      throw new Error(`Unexpected request ${path}`);
    });
    serveExistingBranch(fetchImpl);

    const result = await createGithubPullRequest(input, { ...options, fetchImpl });
    expect(result.prNumber).toBe(42);
    expect(result.commitSha).toBe("commit-sha");
    expect(vi.mocked(fetchImpl).mock.calls.some(([, init]) => (init?.method ?? "GET") !== "GET")).toBe(false);
  });

  it("создаёт PR на уже существующей ветке после потери ответа на создание PR", async () => {
    const fetchImpl: FetchLike = vi.fn(async (url, init) => {
      const path = new URL(url).pathname;
      if (path.endsWith("/pulls") && (init?.method ?? "GET") === "GET") return response(200, []);
      if (path.endsWith("/pulls") && init?.method === "POST") return response(201, pull(43));
      throw new Error(`Unexpected request ${path}`);
    });
    serveExistingBranch(fetchImpl);

    const result = await createGithubPullRequest(input, { ...options, fetchImpl });
    expect(result.prNumber).toBe(43);
    expect(vi.mocked(fetchImpl).mock.calls.some(([url, init]) => init?.method === "POST" && url.endsWith("/git/refs"))).toBe(false);
  });

  it("не принимает существующую ветку с другим содержимым", async () => {
    const fetchImpl: FetchLike = vi.fn(async (url) => {
      if (new URL(url).pathname.endsWith("/pulls")) return response(200, [pull()]);
      throw new Error(`Unexpected request ${url}`);
    });
    serveExistingBranch(fetchImpl, "commit-sha", "# Stale content");

    await expect(createGithubPullRequest(input, { ...options, fetchImpl })).rejects.toThrow("exact publication files");
  });

  it("не считает закрытый PR успехом и открывает новый PR на той же точной ветке", async () => {
    const fetchImpl: FetchLike = vi.fn(async (url, init) => {
      const path = new URL(url).pathname;
      if (path.endsWith("/pulls") && (init?.method ?? "GET") === "GET") return response(200, [pull(42, "closed")]);
      if (path.endsWith("/pulls") && init?.method === "POST") return response(201, pull(43));
      throw new Error(`Unexpected request ${path}`);
    });
    serveExistingBranch(fetchImpl);

    const result = await createGithubPullRequest(input, { ...options, fetchImpl });
    expect(result.prNumber).toBe(43);
  });

  it("восстанавливается после гонки создания ref и не перезаписывает чужую ветку", async () => {
    const fetchImpl: FetchLike = vi.fn(async (url, init) => {
      const method = init?.method ?? "GET";
      const path = new URL(url).pathname;
      if (path.endsWith("/pulls") && method === "GET") return response(200, []);
      if (path.endsWith(`/git/ref/heads/${encodeURIComponent(BRANCH)}`) && method === "GET") return response(404, { message: "Not Found" });
      if (path.endsWith("/git/ref/heads/main")) return response(200, { object: { sha: "base-sha" } });
      if (path.endsWith("/git/commits/base-sha")) return response(200, { tree: { sha: "base-tree" } });
      if (path.endsWith("/git/blobs")) return response(201, { sha: "blob-sha" });
      if (path.endsWith("/git/trees") && method === "POST") return response(201, { sha: "new-tree" });
      if (path.endsWith("/git/commits") && method === "POST") return response(201, { sha: "commit-sha" });
      if (path.endsWith("/git/refs") && method === "POST") return response(422, { message: "Reference already exists" });
      if (path.endsWith("/pulls") && method === "POST") return response(201, pull(43));
      throw new Error(`Unexpected request ${method} ${path}`);
    });
    const existingFetch: FetchLike = vi.fn(async (url) => {
      const path = new URL(url).pathname;
      if (path.endsWith(`/git/ref/heads/${encodeURIComponent(BRANCH)}`)) return response(200, { object: { sha: "commit-sha" } });
      if (path.endsWith("/git/commits/commit-sha")) return response(200, { tree: { sha: "existing-tree" } });
      if (path.endsWith("/git/trees/existing-tree")) {
        return response(200, { truncated: false, tree: [{ path: input.files[0]!.path, mode: "100644", type: "blob", sha: blobSha(input.files[0]!.content) }] });
      }
      throw new Error(`Unexpected request ${path}`);
    });
    const original = vi.mocked(fetchImpl).getMockImplementation()!;
    vi.mocked(fetchImpl).mockImplementation(async (url, init) => {
      if ((init?.method ?? "GET") === "GET" && url.includes(`/git/ref/heads/${encodeURIComponent(BRANCH)}`)) {
        const first = await original(url, init);
        if (first.status === 404) return response(200, { object: { sha: "commit-sha" } });
      }
      if (url.includes("/git/commits/commit-sha") || url.includes("/git/trees/existing-tree")) return existingFetch(url, init);
      return original(url, init);
    });

    const result = await createGithubPullRequest(input, { ...options, fetchImpl });
    expect(result.prNumber).toBe(43);
  });

  it("редактирует токен из ошибок провайдера и сети", async () => {
    const fetchImpl: FetchLike = vi.fn(async () => response(500, { message: `bad credential ${options.token}` }));
    let message = "";
    try {
      await createGithubPullRequest(input, { ...options, fetchImpl });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("[redacted]");
    expect(message).not.toContain(options.token);

    const networkFetch: FetchLike = vi.fn(async () => { throw new Error(`network leaked ${options.token}`); });
    await expect(createGithubPullRequest(input, { ...options, fetchImpl: networkFetch })).rejects.not.toThrow(options.token);
  });

  it("отклоняет небезопасный PR URL, абсолютный путь и traversal", async () => {
    expect(() => normalizeGithubContentPath("../articles")).toThrow(GithubPrError);
    expect(() => normalizeGithubContentPath("/content/articles")).toThrow(GithubPrError);
    await expect(createGithubPullRequest({
      ...input,
      files: [{ path: "/content/articles/test.mdx", content: "bad" }],
    }, options)).rejects.toThrow("must be relative");
    await expect(createGithubPullRequest({
      ...input,
      files: [{ path: "content/other/test.mdx", content: "bad" }],
    }, options)).rejects.toThrow("outside publication contentPath");

    const fetchImpl: FetchLike = vi.fn(async (url) => {
      if (new URL(url).pathname.endsWith("/pulls")) {
        return response(200, [{ ...pull(), html_url: `https://user:${options.token}@github.test/owner/site/pull/42` }]);
      }
      throw new Error(`Unexpected request ${url}`);
    });
    serveExistingBranch(fetchImpl);
    await expect(createGithubPullRequest(input, { ...options, fetchImpl })).rejects.toThrow("unsafe pull request URL");
  });
});

type PullStatus = {
  state: "open" | "closed";
  merged: boolean;
  branch: string;
  baseBranch: string;
  headSha: string;
  baseCommitSha: string | null;
  baseReady: boolean;
};

function statusReader() {
  const read = (github as unknown as {
    getGithubPullRequestStatus?: (
      input: { prNumber: number; branch: string; baseBranch: string; files?: readonly { path: string; content: string }[] },
      options: GithubPrOptions,
    ) => Promise<PullStatus>;
  }).getGithubPullRequestStatus;
  expect(read).toBeTypeOf("function");
  return read!;
}

function statusPull(overrides: Record<string, unknown> = {}) {
  return {
    ...pull(42, "closed"),
    merged: true,
    head: { ref: BRANCH, sha: "squashed-head-sha" },
    ...overrides,
  };
}

describe("GitHub PR merge readiness", () => {
  it("оставляет открытый PR pending и не читает base tree", async () => {
    const fetchImpl: FetchLike = vi.fn(async () => response(200, statusPull({ state: "open", merged: false })));
    const result = await statusReader()({
      prNumber: 42,
      branch: BRANCH,
      baseBranch: "main",
      files: input.files,
    }, { ...options, fetchImpl });

    expect(result).toMatchObject({ state: "open", merged: false, baseReady: false, baseCommitSha: null });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("принимает squash merge по точным blob на текущем base branch", async () => {
    const fetchImpl: FetchLike = vi.fn(async (url) => {
      const path = new URL(url).pathname;
      if (path.endsWith("/pulls/42")) return response(200, statusPull());
      if (path.endsWith("/git/ref/heads/main")) return response(200, { object: { sha: "current-base-sha" } });
      if (path.endsWith("/git/commits/current-base-sha")) return response(200, { tree: { sha: "current-base-tree" } });
      if (path.endsWith("/git/trees/current-base-tree")) return response(200, {
        truncated: false,
        tree: [{ path: input.files[0]!.path, mode: "100644", type: "blob", sha: blobSha(input.files[0]!.content) }],
      });
      throw new Error(`Unexpected request ${path}`);
    });

    const result = await statusReader()({
      prNumber: 42,
      branch: BRANCH,
      baseBranch: "main",
      files: input.files,
    }, { ...options, fetchImpl });

    expect(result).toMatchObject({
      state: "closed",
      merged: true,
      headSha: "squashed-head-sha",
      baseCommitSha: "current-base-sha",
      baseReady: true,
    });
    expect(vi.mocked(fetchImpl).mock.calls.some(([url]) => url.includes("squashed-head-sha"))).toBe(false);
  });

  it("не считает merged PR готовым, если текущий base содержит другое содержимое", async () => {
    const fetchImpl: FetchLike = vi.fn(async (url) => {
      const path = new URL(url).pathname;
      if (path.endsWith("/pulls/42")) return response(200, statusPull());
      if (path.endsWith("/git/ref/heads/main")) return response(200, { object: { sha: "current-base-sha" } });
      if (path.endsWith("/git/commits/current-base-sha")) return response(200, { tree: { sha: "current-base-tree" } });
      if (path.endsWith("/git/trees/current-base-tree")) return response(200, {
        truncated: false,
        tree: [{ path: input.files[0]!.path, mode: "100644", type: "blob", sha: blobSha("# Other content") }],
      });
      throw new Error(`Unexpected request ${path}`);
    });

    const result = await statusReader()({
      prNumber: 42,
      branch: BRANCH,
      baseBranch: "main",
      files: input.files,
    }, { ...options, fetchImpl });
    expect(result.baseReady).toBe(false);
  });

  it("различает закрытый unmerged PR как terminal verdict", async () => {
    const fetchImpl: FetchLike = vi.fn(async () => response(200, statusPull({ merged: false })));
    const result = await statusReader()({
      prNumber: 42,
      branch: BRANCH,
      baseBranch: "main",
      files: input.files,
    }, { ...options, fetchImpl });
    expect(result).toMatchObject({ state: "closed", merged: false, baseReady: false });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
