import type { SshPool } from "./ssh";
import type { GitRepoRecord, ServerRecord } from "./store";

// The Git tab drives the git CLI already installed on the managed server
// over SSH. Fleetdeck stores only the repo registration (name + path);
// credentials for remotes stay on the target (deploy keys, credential
// helpers), and remote URLs are masked before they reach the browser.

export class GitHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly needsConfirm = false,
  ) {
    super(message);
  }
}

const CONTROL_PATTERN = /[\0-\x1f\x7f]/;
const BRANCH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const HASH_PATTERN = /^[0-9a-f]{4,40}$/i;
const STASH_REF_PATTERN = /^stash@\{\d+\}$/;

const STATUS_TIMEOUT_MS = 20_000;
const ACTION_TIMEOUT_MS = 60_000;
const NETWORK_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_CHARS = 8_000;
const MAX_DIFF_BYTES = 200_000;
const MAX_SCAN_RESULTS = 200;

export interface GitCommitInfo {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  at: string;
}

export interface GitFileStatus {
  path: string;
  origPath: string | null;
  indexStatus: string;
  worktreeStatus: string;
  kind: "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted" | "typechange";
}

export interface GitRepoStatus {
  branch: string | null;
  detached: boolean;
  head: GitCommitInfo | null;
  clean: boolean;
  changedCount: number;
  stagedCount: number;
  untrackedCount: number;
  conflictedCount: number;
  ahead: number | null;
  behind: number | null;
  remoteUrl: string | null;
  toplevel: string;
}

export interface GitBranchInfo {
  name: string;
  remote: boolean;
  current: boolean;
  shortHash: string;
  upstream: string | null;
}

export interface GitStashInfo {
  ref: string;
  hash: string;
  subject: string;
  at: string;
}

export interface GitRepoDetail {
  status: GitRepoStatus;
  files: GitFileStatus[];
  branches: GitBranchInfo[];
  commits: GitCommitInfo[];
  stashes: GitStashInfo[];
}

export interface GitDiff {
  path: string;
  staged: string;
  worktree: string;
  untracked: string;
  truncated: boolean;
}

export type GitActionName =
  | "fetch"
  | "pull"
  | "push"
  | "force-push"
  | "checkout"
  | "create-branch"
  | "delete-branch"
  | "commit"
  | "stash-push"
  | "stash-pop"
  | "stash-drop"
  | "reset-hard"
  | "discard-file";

export interface GitActionInput {
  action: GitActionName;
  branch?: string;
  remote?: boolean;
  startPoint?: string;
  message?: string;
  files?: string[];
  path?: string;
  ref?: string;
  target?: string;
  confirm?: boolean;
}

export interface GitActionResult {
  ok: true;
  action: GitActionName;
  output: string;
  commit: string | null;
}

const DESTRUCTIVE_ACTIONS = new Set<GitActionName>([
  "force-push",
  "delete-branch",
  "reset-hard",
  "discard-file",
  "stash-drop",
]);

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function readString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  return typeof value === "string" ? value : "";
}

export function validateRepoName(value: string): string {
  const name = value.trim();
  if (!name) throw new GitHttpError(400, "Repository name is required");
  if (name.length > 100 || CONTROL_PATTERN.test(name)) {
    throw new GitHttpError(400, "Repository name must be at most 100 characters");
  }
  return name;
}

export function validateAbsolutePath(value: string, label: string): string {
  const trimmed = value.trim().replace(/\/+$/, "");
  if (!trimmed.startsWith("/") || trimmed === "/") {
    throw new GitHttpError(400, `${label} must be an absolute path below /`);
  }
  if (CONTROL_PATTERN.test(trimmed) || /["\\]/.test(trimmed)) {
    throw new GitHttpError(400, `${label} must not contain quotes or control characters`);
  }
  if (trimmed.split("/").includes("..")) {
    throw new GitHttpError(400, `${label} must not contain .. segments`);
  }
  if (trimmed.length > 500) throw new GitHttpError(400, `${label} is too long`);
  return trimmed;
}

export function validateRepoInput(body: Record<string, unknown>): {
  name: string;
  path: string;
} {
  return {
    name: validateRepoName(readString(body, "name")),
    path: validateAbsolutePath(readString(body, "path"), "Repository path"),
  };
}

export function validateBranchName(value: string, label = "Branch name"): string {
  const branch = value.trim();
  if (
    !branch ||
    branch.length > 200 ||
    !BRANCH_PATTERN.test(branch) ||
    branch.includes("..") ||
    branch.includes("//") ||
    branch.endsWith("/") ||
    branch.endsWith(".lock") ||
    branch === "HEAD"
  ) {
    throw new GitHttpError(400, `${label} is not a valid git branch name`);
  }
  return branch;
}

function validateStartPoint(value: string): string {
  const start = value.trim();
  if (HASH_PATTERN.test(start)) return start;
  return validateBranchName(start, "Start point");
}

function validateResetTarget(value: string): string {
  const target = value.trim();
  if (!target) return "HEAD";
  if (/^HEAD([~^]\d*)?$/.test(target) || HASH_PATTERN.test(target)) return target;
  return validateBranchName(target, "Reset target");
}

export function validateRelativeFilePath(value: string): string {
  const filePath = value.trim();
  if (
    !filePath ||
    filePath.length > 500 ||
    filePath.startsWith("/") ||
    CONTROL_PATTERN.test(filePath) ||
    filePath.split("/").includes("..")
  ) {
    throw new GitHttpError(400, "File path must be relative to the repository root");
  }
  return filePath;
}

export function validateCloneUrl(value: string): string {
  const url = value.trim();
  if (!url || url.length > 500 || /\s/.test(url) || CONTROL_PATTERN.test(url)) {
    throw new GitHttpError(400, "Repository URL is required and must not contain spaces");
  }
  if (url.startsWith("-")) {
    throw new GitHttpError(400, "Repository URL must not start with a dash");
  }
  const scheme = /^(https?|git|ssh):\/\/.+/i.test(url);
  const scpLike = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:.+/.test(url);
  if (!scheme && !scpLike) {
    throw new GitHttpError(
      400,
      "Repository URL must be an https://, ssh://, git://, or git@host:path URL",
    );
  }
  return url;
}

// Remote URLs can carry an embedded token (https://user:token@host/...).
// The browser only ever sees the masked form.
export function maskGitUrl(url: string): string {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]+@/i, "$1***@");
}

export function scrubGitOutput(text: string): string {
  const scrubbed = text.replace(
    /([a-z][a-z0-9+.-]*:\/\/)[^@\s/'"]+@/gi,
    "$1***@",
  );
  const trimmed = scrubbed.trim();
  return trimmed.length > MAX_OUTPUT_CHARS
    ? `${trimmed.slice(0, MAX_OUTPUT_CHARS)}\n… output truncated`
    : trimmed;
}

function kindFromStatus(x: string, y: string): GitFileStatus["kind"] {
  if (x === "?" && y === "?") return "untracked";
  if (x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D")) {
    return "conflicted";
  }
  if (x === "R" || y === "R") return "renamed";
  if (x === "A" || y === "A") return "added";
  if (x === "D" || y === "D") return "deleted";
  if (x === "T" || y === "T") return "typechange";
  return "modified";
}

export function parsePorcelain(text: string): GitFileStatus[] {
  const files: GitFileStatus[] = [];
  for (const line of text.split("\n")) {
    if (line.length < 4) continue;
    const indexStatus = line[0];
    const worktreeStatus = line[1];
    let rest = line.slice(3);
    let origPath: string | null = null;
    const renameAt = rest.indexOf(" -> ");
    if (renameAt !== -1 && (indexStatus === "R" || indexStatus === "C")) {
      origPath = rest.slice(0, renameAt);
      rest = rest.slice(renameAt + 4);
    }
    files.push({
      path: rest,
      origPath,
      indexStatus,
      worktreeStatus,
      kind: kindFromStatus(indexStatus, worktreeStatus),
    });
  }
  return files;
}

function parseCommitLine(line: string): GitCommitInfo | null {
  const parts = line.split("\x1f");
  if (parts.length < 5 || !parts[0]) return null;
  return {
    hash: parts[0],
    shortHash: parts[1],
    subject: parts[2],
    author: parts[3],
    at: parts[4],
  };
}

function parseBranches(text: string): GitBranchInfo[] {
  const branches: GitBranchInfo[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const [refname, shortHash, upstream, head] = line.split("\t");
    if (!refname) continue;
    if (refname.startsWith("refs/heads/")) {
      branches.push({
        name: refname.slice("refs/heads/".length),
        remote: false,
        current: head === "*",
        shortHash: shortHash ?? "",
        upstream: upstream ? upstream : null,
      });
    } else if (refname.startsWith("refs/remotes/")) {
      const name = refname.slice("refs/remotes/".length);
      // origin/HEAD is a symbolic pointer, not a branch to check out.
      if (name.endsWith("/HEAD")) continue;
      branches.push({
        name,
        remote: true,
        current: false,
        shortHash: shortHash ?? "",
        upstream: null,
      });
    }
  }
  return branches;
}

function parseStashes(text: string): GitStashInfo[] {
  const stashes: GitStashInfo[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const parts = line.split("\x1f");
    if (parts.length < 4) continue;
    stashes.push({ ref: parts[0], hash: parts[1], subject: parts[2], at: parts[3] });
  }
  return stashes;
}

// Splits the marker-sectioned script output into named sections.
function parseSections(text: string): Map<string, string> {
  const sections = new Map<string, string>();
  let current: string | null = null;
  let lines: string[] = [];
  const flush = () => {
    if (current !== null) sections.set(current, lines.join("\n"));
  };
  for (const line of text.split("\n")) {
    const marker = line.match(/^__FD_([A-Z]+)__$/);
    if (marker) {
      flush();
      current = marker[1];
      lines = [];
    } else if (current !== null) {
      lines.push(line);
    }
  }
  flush();
  return sections;
}

function summaryScript(repoPath: string, detail: boolean): string {
  const lines = [
    "export GIT_TERMINAL_PROMPT=0",
    `cd ${shellQuote(repoPath)} 2>/dev/null || { echo __FD_ERROR__; echo missing; exit 0; }`,
    "git rev-parse --is-inside-work-tree >/dev/null 2>&1 || { echo __FD_ERROR__; echo notrepo; exit 0; }",
    "echo __FD_BRANCH__",
    "git symbolic-ref --short -q HEAD 2>/dev/null",
    "echo __FD_DETACHED__",
    "git symbolic-ref -q HEAD >/dev/null 2>&1 && echo no || echo yes",
    "echo __FD_HEAD__",
    "git log -1 --format='%H%x1f%h%x1f%s%x1f%an%x1f%aI' 2>/dev/null",
    "echo __FD_STATUS__",
    "git -c core.quotepath=false status --porcelain=v1",
    "echo __FD_AHEAD__",
    "git rev-list --left-right --count 'HEAD...@{upstream}' 2>/dev/null",
    "echo __FD_REMOTE__",
    "git remote get-url origin 2>/dev/null",
    "echo __FD_TOPLEVEL__",
    "git rev-parse --show-toplevel",
  ];
  if (detail) {
    lines.push(
      "echo __FD_BRANCHES__",
      "git for-each-ref --format='%(refname)%09%(objectname:short)%09%(upstream:short)%09%(HEAD)' refs/heads refs/remotes",
      "echo __FD_LOG__",
      "git log -20 --format='%H%x1f%h%x1f%s%x1f%an%x1f%aI' 2>/dev/null",
      "echo __FD_STASHES__",
      "git stash list --format='%gd%x1f%H%x1f%gs%x1f%cI' 2>/dev/null",
    );
  }
  return lines.join("\n");
}

function statusFromSections(
  sections: Map<string, string>,
  fallbackPath: string,
): { status: GitRepoStatus; files: GitFileStatus[] } {
  const files = parsePorcelain(sections.get("STATUS") ?? "");
  const branch = (sections.get("BRANCH") ?? "").trim();
  const aheadRaw = (sections.get("AHEAD") ?? "").trim().split(/\s+/);
  const ahead = aheadRaw.length === 2 ? Number(aheadRaw[0]) : NaN;
  const behind = aheadRaw.length === 2 ? Number(aheadRaw[1]) : NaN;
  const remote = (sections.get("REMOTE") ?? "").trim();
  const headLine = (sections.get("HEAD") ?? "").trim().split("\n")[0] ?? "";
  return {
    files,
    status: {
      branch: branch ? branch : null,
      detached: (sections.get("DETACHED") ?? "").trim() === "yes",
      head: parseCommitLine(headLine),
      clean: files.length === 0,
      changedCount: files.filter((f) => f.kind !== "untracked").length,
      stagedCount: files.filter(
        (f) => f.indexStatus !== " " && f.indexStatus !== "?",
      ).length,
      untrackedCount: files.filter((f) => f.kind === "untracked").length,
      conflictedCount: files.filter((f) => f.kind === "conflicted").length,
      ahead: Number.isInteger(ahead) ? ahead : null,
      behind: Number.isInteger(behind) ? behind : null,
      remoteUrl: remote ? maskGitUrl(remote) : null,
      toplevel: (sections.get("TOPLEVEL") ?? "").trim() || fallbackPath,
    },
  };
}

export class GitEngine {
  // One mutating action per repo at a time; two git processes writing the
  // same index only produce lock errors and confusing state.
  private readonly busy = new Set<string>();

  constructor(private readonly pool: SshPool) {}

  isBusy(repoId: string): boolean {
    return this.busy.has(repoId);
  }

  private async sections(
    server: ServerRecord,
    repoPath: string,
    detail: boolean,
  ): Promise<Map<string, string>> {
    const result = await this.pool.exec(server, summaryScript(repoPath, detail), {
      timeoutMs: STATUS_TIMEOUT_MS,
    });
    const sections = parseSections(result.stdout);
    const error = (sections.get("ERROR") ?? "").trim();
    if (error === "missing") {
      throw new GitHttpError(
        400,
        `Path ${repoPath} does not exist on ${server.name}`,
      );
    }
    if (error === "notrepo") {
      throw new GitHttpError(
        400,
        `Path ${repoPath} is not a git working tree on ${server.name} (bare repositories are not supported)`,
      );
    }
    if (result.exitCode !== 0 && sections.size === 0) {
      throw new GitHttpError(
        502,
        scrubGitOutput(result.stderr) ||
          `Reading git status failed on ${server.name} (exit code ${result.exitCode}). Is git installed there?`,
      );
    }
    return sections;
  }

  // Validates that the path is a working tree and returns the canonical
  // repository root, so registering a subdirectory stores the root.
  async assertRepo(server: ServerRecord, repoPath: string): Promise<string> {
    const sections = await this.sections(server, repoPath, false);
    const { status } = statusFromSections(sections, repoPath);
    return status.toplevel;
  }

  async status(server: ServerRecord, repo: GitRepoRecord): Promise<GitRepoStatus> {
    const sections = await this.sections(server, repo.path, false);
    return statusFromSections(sections, repo.path).status;
  }

  async detail(server: ServerRecord, repo: GitRepoRecord): Promise<GitRepoDetail> {
    const sections = await this.sections(server, repo.path, true);
    const { status, files } = statusFromSections(sections, repo.path);
    const commits = (sections.get("LOG") ?? "")
      .split("\n")
      .map(parseCommitLine)
      .filter((commit): commit is GitCommitInfo => commit !== null);
    return {
      status,
      files,
      branches: parseBranches(sections.get("BRANCHES") ?? ""),
      commits,
      stashes: parseStashes(sections.get("STASHES") ?? ""),
    };
  }

  async scan(
    server: ServerRecord,
    parentPath: string,
  ): Promise<Array<{ name: string; path: string }>> {
    const script = [
      `[ -d ${shellQuote(parentPath)} ] || { echo __FD_ERROR__; exit 0; }`,
      `for d in ${shellQuote(parentPath)}/*/; do [ -e "$d/.git" ] && printf '%s\\n' "\${d%/}"; done`,
    ].join("\n");
    const result = await this.pool.exec(server, script, {
      timeoutMs: STATUS_TIMEOUT_MS,
    });
    if (result.stdout.includes("__FD_ERROR__")) {
      throw new GitHttpError(400, `Path ${parentPath} does not exist on ${server.name}`);
    }
    return result.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, MAX_SCAN_RESULTS)
      .map((repoPath) => ({
        name: repoPath.split("/").filter(Boolean).pop() ?? repoPath,
        path: repoPath,
      }));
  }

  private async run(
    server: ServerRecord,
    repoPath: string | null,
    args: string[],
    options: { input?: string; timeoutMs?: number; allowFail?: boolean } = {},
  ): Promise<{ stdout: string; stderr: string; exitCode: number; output: string }> {
    const prefix = repoPath
      ? `GIT_TERMINAL_PROMPT=0 git -C ${shellQuote(repoPath)}`
      : "GIT_TERMINAL_PROMPT=0 git";
    const command = `${prefix} ${args.map(shellQuote).join(" ")}`;
    const execOptions = { timeoutMs: options.timeoutMs ?? ACTION_TIMEOUT_MS };
    const result =
      options.input !== undefined
        ? await this.pool.execInput(server, command, options.input, execOptions)
        : await this.pool.exec(server, command, execOptions);
    const output = scrubGitOutput(
      [result.stdout, result.stderr].filter((part) => part.trim()).join("\n"),
    );
    if (result.exitCode !== 0 && !options.allowFail) {
      throw new GitHttpError(
        502,
        output || `git ${args[0]} failed on ${server.name} (exit code ${result.exitCode})`,
      );
    }
    return { ...result, output };
  }

  async diff(
    server: ServerRecord,
    repo: GitRepoRecord,
    filePath: string,
  ): Promise<GitDiff> {
    const validated = validateRelativeFilePath(filePath);
    const statusResult = await this.run(
      server,
      repo.path,
      ["-c", "core.quotepath=false", "status", "--porcelain=v1", "--", validated],
      { timeoutMs: STATUS_TIMEOUT_MS },
    );
    const entry = parsePorcelain(statusResult.stdout)[0];
    const untracked = entry?.kind === "untracked";

    const cap = MAX_DIFF_BYTES + 1;
    const diffCommand = (args: string[]) =>
      `GIT_TERMINAL_PROMPT=0 git -C ${shellQuote(repo.path)} ${args
        .map(shellQuote)
        .join(" ")} | head -c ${cap}`;
    const read = async (args: string[]): Promise<string> => {
      const result = await this.pool.exec(server, diffCommand(args), {
        timeoutMs: STATUS_TIMEOUT_MS,
      });
      return result.stdout;
    };

    let staged = "";
    let worktree = "";
    let untrackedDiff = "";
    if (untracked) {
      untrackedDiff = await read([
        "diff",
        "--no-index",
        "--no-color",
        "--",
        "/dev/null",
        validated,
      ]);
    } else {
      staged = await read(["diff", "--cached", "--no-color", "--", validated]);
      worktree = await read(["diff", "--no-color", "--", validated]);
    }
    const truncated =
      staged.length > MAX_DIFF_BYTES ||
      worktree.length > MAX_DIFF_BYTES ||
      untrackedDiff.length > MAX_DIFF_BYTES;
    const clip = (text: string) =>
      text.length > MAX_DIFF_BYTES ? text.slice(0, MAX_DIFF_BYTES) : text;
    return {
      path: validated,
      staged: clip(staged),
      worktree: clip(worktree),
      untracked: clip(untrackedDiff),
      truncated,
    };
  }

  async clone(
    server: ServerRecord,
    url: string,
    directory: string,
  ): Promise<{ output: string; toplevel: string }> {
    const validatedUrl = validateCloneUrl(url);
    const validatedDir = validateAbsolutePath(directory, "Clone directory");
    const lockKey = `clone:${server.id}:${validatedDir}`;
    if (this.busy.has(lockKey)) {
      throw new GitHttpError(409, `A clone into ${validatedDir} is already running`);
    }
    this.busy.add(lockKey);
    try {
      const parent = validatedDir.slice(0, validatedDir.lastIndexOf("/")) || "/";
      const command =
        `mkdir -p -- ${shellQuote(parent)} && ` +
        `GIT_TERMINAL_PROMPT=0 git clone ${shellQuote(validatedUrl)} ${shellQuote(validatedDir)}`;
      const result = await this.pool.exec(server, command, {
        timeoutMs: NETWORK_TIMEOUT_MS,
      });
      const output = scrubGitOutput(
        [result.stdout, result.stderr].filter((part) => part.trim()).join("\n"),
      );
      if (result.exitCode !== 0) {
        throw new GitHttpError(
          502,
          output || `git clone failed on ${server.name} (exit code ${result.exitCode})`,
        );
      }
      const toplevel = await this.assertRepo(server, validatedDir);
      return { output, toplevel };
    } finally {
      this.busy.delete(lockKey);
    }
  }

  async action(
    server: ServerRecord,
    repo: GitRepoRecord,
    input: GitActionInput,
  ): Promise<GitActionResult> {
    const { action } = input;
    if (DESTRUCTIVE_ACTIONS.has(action) && input.confirm !== true) {
      throw new GitHttpError(
        409,
        `This ${action.replace(/-/g, " ")} is destructive and needs explicit confirmation`,
        true,
      );
    }
    if (this.busy.has(repo.id)) {
      throw new GitHttpError(
        409,
        `Another git action is running for ${repo.name}; wait for it to finish`,
      );
    }
    this.busy.add(repo.id);
    try {
      return await this.runAction(server, repo, input);
    } finally {
      this.busy.delete(repo.id);
    }
  }

  private async runAction(
    server: ServerRecord,
    repo: GitRepoRecord,
    input: GitActionInput,
  ): Promise<GitActionResult> {
    const done = (output: string, commit: string | null = null): GitActionResult => ({
      ok: true,
      action: input.action,
      output,
      commit,
    });

    switch (input.action) {
      case "fetch": {
        const result = await this.run(server, repo.path, ["fetch", "--all", "--prune"], {
          timeoutMs: NETWORK_TIMEOUT_MS,
        });
        return done(result.output || "Fetch complete. Everything is up to date.");
      }
      case "pull": {
        // Fast-forward only: a diverged branch stops here with git's own
        // message instead of creating a merge the user did not ask for.
        const result = await this.run(server, repo.path, ["pull", "--ff-only"], {
          timeoutMs: NETWORK_TIMEOUT_MS,
        });
        return done(result.output);
      }
      case "push": {
        const result = await this.run(server, repo.path, ["push"], {
          timeoutMs: NETWORK_TIMEOUT_MS,
        });
        return done(result.output || "Push complete.");
      }
      case "force-push": {
        const result = await this.run(
          server,
          repo.path,
          ["push", "--force-with-lease"],
          { timeoutMs: NETWORK_TIMEOUT_MS },
        );
        return done(result.output || "Force push complete.");
      }
      case "checkout": {
        const branch = validateBranchName(input.branch ?? "");
        if (input.remote) {
          const local = branch.slice(branch.indexOf("/") + 1);
          if (!local || local === branch) {
            throw new GitHttpError(400, "Remote branch must look like origin/<branch>");
          }
          validateBranchName(local);
          const result = await this.run(server, repo.path, [
            "switch",
            "-c",
            local,
            "--track",
            branch,
          ]);
          return done(result.output || `Switched to a new branch '${local}' tracking ${branch}.`);
        }
        const result = await this.run(server, repo.path, ["switch", branch]);
        return done(result.output || `Switched to branch '${branch}'.`);
      }
      case "create-branch": {
        const branch = validateBranchName(input.branch ?? "");
        const args = ["switch", "-c", branch];
        if (input.startPoint?.trim()) args.push(validateStartPoint(input.startPoint));
        const result = await this.run(server, repo.path, args);
        return done(result.output || `Switched to a new branch '${branch}'.`);
      }
      case "delete-branch": {
        const branch = validateBranchName(input.branch ?? "");
        const result = await this.run(server, repo.path, ["branch", "-D", branch]);
        return done(result.output || `Deleted branch ${branch}.`);
      }
      case "commit": {
        const message = (input.message ?? "").trim();
        if (!message) throw new GitHttpError(400, "Commit message is required");
        if (message.length > 5000 || message.includes("\0")) {
          throw new GitHttpError(400, "Commit message is too long");
        }
        const files = (input.files ?? []).map(validateRelativeFilePath);
        if (files.length > 0) {
          await this.run(server, repo.path, ["add", "--", ...files]);
        } else {
          await this.run(server, repo.path, ["add", "-A"]);
        }
        // The message travels over stdin, never through a shell string.
        const result = await this.run(server, repo.path, ["commit", "-F", "-"], {
          input: `${message}\n`,
        });
        const head = await this.run(server, repo.path, ["rev-parse", "HEAD"], {
          allowFail: true,
        });
        const commit = head.stdout.trim() || null;
        return done(result.output, commit);
      }
      case "stash-push": {
        const args = ["stash", "push", "--include-untracked"];
        const message = (input.message ?? "").trim();
        if (message) {
          if (message.length > 200 || CONTROL_PATTERN.test(message)) {
            throw new GitHttpError(400, "Stash message must be a single line of at most 200 characters");
          }
          args.push("-m", message);
        }
        const result = await this.run(server, repo.path, args);
        return done(result.output);
      }
      case "stash-pop": {
        const args = ["stash", "pop"];
        if (input.ref?.trim()) {
          if (!STASH_REF_PATTERN.test(input.ref.trim())) {
            throw new GitHttpError(400, "Stash reference must look like stash@{0}");
          }
          args.push(input.ref.trim());
        }
        const result = await this.run(server, repo.path, args);
        return done(result.output);
      }
      case "stash-drop": {
        const ref = (input.ref ?? "").trim();
        if (!STASH_REF_PATTERN.test(ref)) {
          throw new GitHttpError(400, "Stash reference must look like stash@{0}");
        }
        const result = await this.run(server, repo.path, ["stash", "drop", ref]);
        return done(result.output || `Dropped ${ref}.`);
      }
      case "reset-hard": {
        const target = validateResetTarget(input.target ?? "");
        const result = await this.run(server, repo.path, ["reset", "--hard", target]);
        const head = await this.run(server, repo.path, ["rev-parse", "HEAD"], {
          allowFail: true,
        });
        return done(result.output, head.stdout.trim() || null);
      }
      case "discard-file": {
        const filePath = validateRelativeFilePath(input.path ?? "");
        const statusResult = await this.run(
          server,
          repo.path,
          ["-c", "core.quotepath=false", "status", "--porcelain=v1", "--", filePath],
          { timeoutMs: STATUS_TIMEOUT_MS },
        );
        const entry = parsePorcelain(statusResult.stdout)[0];
        if (!entry) {
          throw new GitHttpError(400, `${filePath} has no local changes to discard`);
        }
        if (entry.kind === "untracked") {
          const absolute = `${repo.path}/${filePath}`;
          const result = await this.pool.exec(
            server,
            `rm -f -- ${shellQuote(absolute)}`,
            { timeoutMs: STATUS_TIMEOUT_MS },
          );
          if (result.exitCode !== 0) {
            throw new GitHttpError(
              502,
              scrubGitOutput(result.stderr) || `Deleting ${filePath} failed on ${server.name}`,
            );
          }
          return done(`Deleted untracked file ${filePath}.`);
        }
        const result = await this.run(server, repo.path, [
          "restore",
          "--staged",
          "--worktree",
          "--",
          filePath,
        ]);
        return done(result.output || `Discarded changes to ${filePath}.`);
      }
      default:
        throw new GitHttpError(400, "Unknown git action");
    }
  }
}
