import { createHash } from "node:crypto";
import { apiJson, type FetchLike } from "./http";

/** GitHub PR publication adapter: branch + PR only, never pushes to the base branch. */

export class GithubPrError extends Error {
  readonly status: number | undefined;
  readonly retryable: boolean;

  constructor(message: string, status?: number, retryable = status === undefined || status === 404 || status === 408 || status === 429 || status >= 500) {
    super(message);
    this.name = "GithubPrError";
    this.status = status;
    this.retryable = retryable;
  }
}

export interface GithubPrFile {
  path: string;
  content: string;
}

export interface GithubPrInput {
  files: readonly GithubPrFile[];
  commitMessage: string;
  title: string;
  body: string;
  /** Stable publication UUID; makes a retry branch recognizable without overwriting it. */
  publicationId: string;
}

export interface GithubPrResult {
  branch: string;
  prNumber: number;
  prUrl: string;
  commitSha: string;
  baseBranch: string;
}

export interface GithubPrOptions {
  token: string;
  repository: string;
  baseBranch: string;
  contentPath: string;
  fetchImpl?: FetchLike;
  apiBase?: string;
  branchPrefix?: string;
}

export interface GithubPrStatusInput {
  prNumber: number;
  branch: string;
  baseBranch: string;
  /** Exact rendered files are preferred; SHA-256 publication artifact supplies them. */
  files?: readonly GithubPrFile[];
  /** Compatibility path for publications created before durable release artifacts. */
  legacyFilePath?: string;
  commitSha?: string;
}

export interface GithubPrStatusResult {
  state: "open" | "closed";
  merged: boolean;
  branch: string;
  baseBranch: string;
  headSha: string;
  baseCommitSha: string | null;
  /** Merged and the current base branch contains the exact expected publication file(s). */
  baseReady: boolean;
}

interface GithubRef {
  object?: { sha?: unknown };
}

interface GithubCommit {
  tree?: { sha?: unknown };
  sha?: unknown;
}

interface GithubBlob {
  sha?: unknown;
}

interface GithubTree {
  sha?: unknown;
  tree?: GithubTreeEntry[];
  truncated?: unknown;
}

interface GithubTreeEntry {
  path?: unknown;
  sha?: unknown;
  type?: unknown;
  mode?: unknown;
}

interface GithubPull {
  number?: unknown;
  html_url?: unknown;
  state?: unknown;
  merged?: unknown;
  head?: { ref?: unknown; sha?: unknown };
  base?: { ref?: unknown };
}

const REPOSITORY_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const PUBLICATION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function normalizeGithubContentPath(path: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!normalized || normalized.startsWith("/") || normalized.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new GithubPrError("Unsafe GitHub content path");
  }
  return normalized;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new GithubPrError(`GitHub response has no ${field}`);
  return value;
}

function requiredPullNumber(value: unknown): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(number) || number < 1) throw new GithubPrError("GitHub response has no pull request number");
  return number;
}

function redactToken(message: string, token: string): string {
  if (!token) return message;
  return message
    .split(token).join("[redacted]")
    .split(encodeURIComponent(token)).join("[redacted]")
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(/\bgh[pousr]_[A-Za-z0-9_]+\b/g, "[redacted]")
    .replace(/\bgithub_pat_[A-Za-z0-9_]+\b/g, "[redacted]");
}

function requiredPullUrl(value: unknown): string {
  const raw = requiredString(value, "pull request URL");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new GithubPrError("GitHub response has an invalid pull request URL");
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || url.search || url.hash) {
    throw new GithubPrError("GitHub response has an unsafe pull request URL");
  }
  return url.toString();
}

function assertBranchName(value: string, field: string): void {
  const hasForbiddenCharacter = [...value].some((character) => {
    const code = character.charCodeAt(0);
    return code <= 0x20 || code === 0x7f || /\s/u.test(character) || "~^:?*[\\".includes(character);
  });
  if (!value || value.length > 255 || value.startsWith("-") || hasForbiddenCharacter
    || value.includes("..") || value.includes("@{") || value.startsWith("/") || value.endsWith("/")
    || value.split("/").some((part) => !part || part.endsWith(".") || part.endsWith(".lock"))) {
    throw new GithubPrError(`Invalid GitHub ${field}`);
  }
}

function blobSha(content: string): string {
  const bytes = Buffer.from(content, "utf8");
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/**
 * Read-only merge gate. Ancestry of the original head commit is deliberately not
 * used: squash/rebase merges can put exact content on base under another SHA.
 */
export async function getGithubPullRequestStatus(
  input: GithubPrStatusInput,
  options: GithubPrOptions,
): Promise<GithubPrStatusResult> {
  if (!REPOSITORY_RE.test(options.repository)) throw new GithubPrError("Invalid GitHub repository", undefined, false);
  assertBranchName(input.branch, "publication branch");
  assertBranchName(input.baseBranch, "base branch");
  if (!Number.isSafeInteger(input.prNumber) || input.prNumber < 1) {
    throw new GithubPrError("Invalid pull request number", undefined, false);
  }
  const files = input.files?.map((file) => {
    if (file.path.startsWith("/") || file.path.startsWith("\\") || /^[A-Za-z]:/.test(file.path)) {
      throw new GithubPrError("GitHub file path must be relative", undefined, false);
    }
    const path = normalizeGithubContentPath(file.path);
    if (Buffer.byteLength(file.content, "utf8") > 1_000_000) {
      throw new GithubPrError("Content file exceeds 1 MB", undefined, false);
    }
    return { path, sha: blobSha(file.content) };
  });
  if (files && (files.length === 0 || files.length > 100 || new Set(files.map((file) => file.path)).size !== files.length)) {
    throw new GithubPrError("Invalid publication file set", undefined, false);
  }
  if (!files && (!input.legacyFilePath || !input.commitSha)) {
    throw new GithubPrError("Exact publication files or legacy file identity required", undefined, false);
  }

  const base = (options.apiBase ?? "https://api.github.com").replace(/\/+$/, "");
  let baseUrl: URL;
  try {
    baseUrl = new URL(base);
  } catch {
    throw new GithubPrError("Invalid GitHub API base URL", undefined, false);
  }
  if ((baseUrl.protocol !== "https:" && baseUrl.protocol !== "http:") || baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash) {
    throw new GithubPrError("Unsafe GitHub API base URL", undefined, false);
  }
  const repoPath = `/repos/${options.repository}`;
  const request = async <T>(path: string): Promise<T> => {
    const outcome = await apiJson<T>(options.fetchImpl, `${base}${path}`, {
      method: "GET",
      headers: {
        authorization: `Bearer ${options.token}`,
        accept: "application/vnd.github+json",
        "content-type": "application/json",
        "x-github-api-version": "2022-11-28",
      },
    });
    if (!outcome.ok) {
      const status = Number(outcome.error.match(/^HTTP (\d+)/)?.[1]);
      throw new GithubPrError(redactToken(outcome.error, options.token), Number.isSafeInteger(status) ? status : undefined);
    }
    return outcome.json;
  };
  const readTree = async (commitSha: string): Promise<GithubTreeEntry[]> => {
    const commit = await request<GithubCommit>(`${repoPath}/git/commits/${encodeURIComponent(commitSha)}`);
    const treeSha = requiredString(commit.tree?.sha, "commit tree SHA");
    const tree = await request<GithubTree>(`${repoPath}/git/trees/${encodeURIComponent(treeSha)}?recursive=1`);
    if (tree.truncated === true || !Array.isArray(tree.tree)) throw new GithubPrError("GitHub tree is incomplete");
    return tree.tree;
  };

  const pull = await request<GithubPull>(`${repoPath}/pulls/${input.prNumber}`);
  if (requiredPullNumber(pull.number) !== input.prNumber
    || pull.head?.ref !== input.branch
    || pull.base?.ref !== input.baseBranch) {
    throw new GithubPrError("Pull request identity does not match publication", undefined, false);
  }
  if (pull.state !== "open" && pull.state !== "closed") throw new GithubPrError("GitHub response has no pull request state");
  if (typeof pull.merged !== "boolean") throw new GithubPrError("GitHub response has no merged state");
  if (pull.state === "open" && pull.merged) throw new GithubPrError("Open pull request cannot be merged", undefined, false);
  const headSha = requiredString(pull.head?.sha, "pull request head SHA");
  const pending: GithubPrStatusResult = {
    state: pull.state,
    merged: pull.merged,
    branch: input.branch,
    baseBranch: input.baseBranch,
    headSha,
    baseCommitSha: null,
    baseReady: false,
  };
  if (!pull.merged) return pending;

  let expected = files;
  if (!expected) {
    const legacyPath = normalizeGithubContentPath(input.legacyFilePath!);
    const source = await readTree(input.commitSha!);
    const entry = source.find((candidate) => candidate.path === legacyPath);
    if (!entry || entry.type !== "blob" || entry.mode !== "100644") {
      throw new GithubPrError("Legacy publication file is missing from its commit", undefined, false);
    }
    expected = [{ path: legacyPath, sha: requiredString(entry.sha, "legacy publication blob SHA") }];
  }

  const ref = await request<GithubRef>(`${repoPath}/git/ref/heads/${encodeURIComponent(input.baseBranch)}`);
  const baseCommitSha = requiredString(ref.object?.sha, "base branch SHA");
  const baseTree = await readTree(baseCommitSha);
  const baseReady = expected.every((file) => {
    const entry = baseTree.find((candidate) => candidate.path === file.path);
    return entry?.type === "blob" && entry.mode === "100644" && entry.sha === file.sha;
  });
  return { ...pending, baseCommitSha, baseReady };
}

export async function createGithubPullRequest(
  input: GithubPrInput,
  options: GithubPrOptions,
): Promise<GithubPrResult> {
  if (!REPOSITORY_RE.test(options.repository)) throw new GithubPrError("Invalid GitHub repository");
  if (!PUBLICATION_ID_RE.test(input.publicationId)) throw new GithubPrError("Invalid publication UUID");
  assertBranchName(options.baseBranch, "base branch");
  if (input.files.length === 0 || input.files.length > 100) throw new GithubPrError("GitHub PR requires 1..100 files");
  const root = normalizeGithubContentPath(options.contentPath);
  const files = input.files.map((file) => {
    if (file.path.startsWith("/") || file.path.startsWith("\\") || /^[A-Za-z]:/.test(file.path)) {
      throw new GithubPrError("GitHub file path must be relative");
    }
    const path = normalizeGithubContentPath(file.path);
    if (!path.startsWith(`${root}/`)) throw new GithubPrError("File is outside publication contentPath");
    if (Buffer.byteLength(file.content, "utf8") > 1_000_000) throw new GithubPrError("Content file exceeds 1 MB");
    return { path, content: file.content };
  });
  if (new Set(files.map((file) => file.path)).size !== files.length) throw new GithubPrError("Duplicate file path");

  const base = (options.apiBase ?? "https://api.github.com").replace(/\/+$/, "");
  let baseUrl: URL;
  try {
    baseUrl = new URL(base);
  } catch {
    throw new GithubPrError("Invalid GitHub API base URL");
  }
  if ((baseUrl.protocol !== "https:" && baseUrl.protocol !== "http:") || baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash) {
    throw new GithubPrError("Unsafe GitHub API base URL");
  }
  const repoPath = `/repos/${options.repository}`;
  const branch = `${options.branchPrefix ?? "seo/content"}-${input.publicationId}`;
  assertBranchName(branch, "publication branch");
  const request = async <T>(path: string, method: string, body?: unknown): Promise<T> => {
    const outcome = await apiJson<T>(options.fetchImpl, `${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${options.token}`,
        accept: "application/vnd.github+json",
        "content-type": "application/json",
        "x-github-api-version": "2022-11-28",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!outcome.ok) {
      const status = Number(outcome.error.match(/^HTTP (\d+)/)?.[1]);
      throw new GithubPrError(redactToken(outcome.error, options.token), Number.isSafeInteger(status) ? status : undefined);
    }
    return outcome.json;
  };

  const validateBranchContent = async (): Promise<string> => {
    const ref = await request<GithubRef>(`${repoPath}/git/ref/heads/${encodeURIComponent(branch)}`, "GET");
    const commitSha = requiredString(ref.object?.sha, "publication branch SHA");
    const commit = await request<GithubCommit>(`${repoPath}/git/commits/${encodeURIComponent(commitSha)}`, "GET");
    const treeSha = requiredString(commit.tree?.sha, "publication branch tree SHA");
    const tree = await request<GithubTree>(`${repoPath}/git/trees/${encodeURIComponent(treeSha)}?recursive=1`, "GET");
    if (tree.truncated === true || !Array.isArray(tree.tree)) throw new GithubPrError("Publication branch tree is incomplete");
    for (const file of files) {
      const entry = tree.tree.find((candidate) => candidate.path === file.path);
      if (!entry || entry.type !== "blob" || entry.mode !== "100644" || entry.sha !== blobSha(file.content)) {
        throw new GithubPrError("Publication branch does not match the exact publication files");
      }
    }
    return commitSha;
  };

  const listOpenPulls = async (): Promise<GithubPull[]> => request<GithubPull[]>(
    `${repoPath}/pulls?state=open&head=${encodeURIComponent(`${options.repository.split("/")[0]}:${branch}`)}`,
    "GET",
  );
  const matchingPull = (pulls: GithubPull[]): GithubPull | undefined => pulls.find((pull) =>
    pull.state === "open"
    && pull.head?.ref === branch
    && pull.base?.ref === options.baseBranch
    && requiredPullNumber(pull.number) > 0,
  );
  const pullResult = (pull: GithubPull, commitSha: string): GithubPrResult => ({
    branch,
    prNumber: requiredPullNumber(pull.number),
    prUrl: requiredPullUrl(pull.html_url),
    commitSha,
    baseBranch: options.baseBranch,
  });
  const createPull = async (commitSha: string): Promise<GithubPrResult> => {
    try {
      const pull = await request<GithubPull>(`${repoPath}/pulls`, "POST", {
        title: input.title,
        body: input.body,
        head: branch,
        base: options.baseBranch,
      });
      return pullResult(pull, commitSha);
    } catch (error) {
      if (!(error instanceof GithubPrError) || error.status !== 422) throw error;
      const raced = matchingPull(await listOpenPulls());
      if (!raced) throw error;
      return pullResult(raced, commitSha);
    }
  };

  // A dropped response after PR creation must not create a second branch/PR on retry.
  const existingPull = matchingPull(await listOpenPulls());
  if (existingPull) return pullResult(existingPull, await validateBranchContent());

  const findBranch = async (): Promise<string | null> => {
    try {
      await request<GithubRef>(`${repoPath}/git/ref/heads/${encodeURIComponent(branch)}`, "GET");
      return branch;
    } catch (error) {
      if (error instanceof GithubPrError && error.status === 404) return null;
      throw error;
    }
  };
  if (await findBranch()) {
    const existingCommitSha = await validateBranchContent();
    return createPull(existingCommitSha);
  }

  const baseRef = await request<GithubRef>(`${repoPath}/git/ref/heads/${encodeURIComponent(options.baseBranch)}`, "GET");
  const baseSha = requiredString(baseRef.object?.sha, "base branch SHA");
  const baseCommit = await request<GithubCommit>(`${repoPath}/git/commits/${baseSha}`, "GET");
  const baseTree = requiredString(baseCommit.tree?.sha, "base tree SHA");

  const tree = [];
  for (const file of files) {
    const blob = await request<GithubBlob>(`${repoPath}/git/blobs`, "POST", {
      content: file.content,
      encoding: "utf-8",
    });
    tree.push({
      path: file.path,
      mode: "100644",
      type: "blob",
      sha: requiredString(blob.sha, "blob SHA"),
    });
  }
  const createdTree = await request<GithubTree>(`${repoPath}/git/trees`, "POST", { base_tree: baseTree, tree });
  const commit = await request<GithubCommit>(`${repoPath}/git/commits`, "POST", {
    message: input.commitMessage,
    tree: requiredString(createdTree.sha, "created tree SHA"),
    parents: [baseSha],
  });
  const commitSha = requiredString(commit.sha, "commit SHA");
  try {
    await request<GithubRef>(`${repoPath}/git/refs`, "POST", {
      ref: `refs/heads/${branch}`,
      sha: commitSha,
    });
  } catch (error) {
    if (!(error instanceof GithubPrError) || error.status !== 422 || !(await findBranch())) throw error;
    const existingCommitSha = await validateBranchContent();
    return createPull(existingCommitSha);
  }
  return createPull(commitSha);
}
