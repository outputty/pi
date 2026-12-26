import { Octokit } from "@octokit/rest";
import { execFileSync } from "node:child_process";

export type RepoCoordinates = { owner: string; repo: string };
export interface GithubContext {
  readonly octokit: Octokit;
  readonly owner: string;
  readonly repo: string;
}
export interface GithubPort {
  resolve(cwd: string): Promise<GithubContext>;
}
export type GithubPortOptions = {
  env?: Record<string, string | undefined>;
  readGhToken?: () => string;
  readRemoteUrl?: (cwd: string) => string;
  createOctokit?: (token: string) => Octokit;
};

const defaultReadGhToken = (): string => {
  try {
    return execFileSync("gh", ["auth", "token"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch {
    return "";
  }
};

const defaultReadRemoteUrl = (cwd: string): string =>
  execFileSync("git", ["remote", "get-url", "origin"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

/**
 * Resolves a GitHub API token from `gh auth token` with `GITHUB_TOKEN` fallback.
 *
 * @example
 * const token = resolveGithubToken(process.env);
 */
export function resolveGithubToken(
  env: Record<string, string | undefined> = process.env,
  readGhToken: () => string = defaultReadGhToken,
): string {
  const token = readGhToken().trim() || env.GITHUB_TOKEN?.trim() || env.GH_TOKEN?.trim() || "";
  if (!token) {
    throw new Error("GitHub authentication required: run `gh auth login` or set GITHUB_TOKEN.");
  }
  return token;
}

/**
 * Parses `{ owner, repo }` from an HTTPS or SSH GitHub remote URL.
 *
 * @example
 * const coords = parseGithubRemote("git@github.com:outputty/pi.git");
 */
export function parseGithubRemote(remoteUrl: string): RepoCoordinates {
  const trimmed = remoteUrl.trim().replace(/\.git$/, "");
  const match = /(?:github\.com[:/])([^/]+)\/([^/]+)$/.exec(trimmed);
  if (!match) {
    throw new Error(`Cannot parse GitHub owner/repo from origin remote: ${remoteUrl}`);
  }
  return { owner: match[1], repo: match[2] };
}

/**
 * Resolves `{ owner, repo }` for the git repository at `cwd`.
 *
 * @example
 * const { owner, repo } = resolveGithubRepo(process.cwd());
 */
export function resolveGithubRepo(
  cwd: string = process.cwd(),
  readRemoteUrl: (dir: string) => string = defaultReadRemoteUrl,
): RepoCoordinates {
  return parseGithubRemote(readRemoteUrl(cwd));
}

/**
 * Creates a DI-compatible `GithubPort` backed by `@octokit/rest`.
 *
 * @example
 * const port = createGithubPort();
 * const { octokit, owner, repo } = await port.resolve(process.cwd());
 */
export function createGithubPort(options: GithubPortOptions = {}): GithubPort {
  const env = options.env ?? process.env;
  const readGhToken = options.readGhToken ?? defaultReadGhToken;
  const readRemoteUrl = options.readRemoteUrl ?? defaultReadRemoteUrl;
  const makeOctokit =
    options.createOctokit ??
    ((token: string) => {
      const baseUrl = env.GITHUB_API_URL?.trim();
      return new Octokit({ auth: token, ...(baseUrl ? { baseUrl } : {}) });
    });

  return {
    async resolve(cwd: string): Promise<GithubContext> {
      const token = resolveGithubToken(env, readGhToken);
      const { owner, repo } = resolveGithubRepo(cwd, readRemoteUrl);
      return { octokit: makeOctokit(token), owner, repo };
    },
  };
}
