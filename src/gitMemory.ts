import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export const DEFAULT_REF = "refs/git-as-memory/memory/v1";
export const SCHEMA_VERSION = 1;

export type MemoryType =
  | "semantic"
  | "episodic"
  | "entity"
  | "working"
  | "hypothesis"
  | string;

export interface MemoryRecord {
  schema_version: number;
  id: string;
  type: MemoryType;
  content: string;
  tags: string[];
  confidence?: number;
  source?: {
    kind?: string;
    session_id?: string;
    turn_id?: string;
    path?: string;
  };
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at?: string;
}

export interface WriteMemoryInput {
  repo: string;
  ref?: string;
  id?: string;
  type?: MemoryType;
  content: string;
  tags?: string[];
  confidence?: number;
  sourceMarkdown?: string;
  source?: MemoryRecord["source"];
  eventsJsonl?: string;
  metadata?: Record<string, unknown>;
  message?: string;
}

export interface ReadOptions {
  repo: string;
  ref?: string;
  includeDeleted?: boolean;
}

export interface MemoryWithFiles {
  record: MemoryRecord;
  path: string;
  sourceMarkdown?: string;
  eventsJsonl?: string;
}

export interface CommitResult {
  commit: string;
  ref: string;
  path: string;
  record: MemoryRecord;
}

export interface MemoryGlobEntry {
  key: string;
  type: string;
  id: string;
  path: string;
  files?: string[];
}

interface GitOptions {
  input?: string;
  env?: NodeJS.ProcessEnv;
  allowFailure?: boolean;
}

function git(repo: string, args: string[], options: GitOptions = {}): string {
  try {
    return execFileSync("git", args, {
      cwd: repo,
      input: options.input,
      encoding: "utf8",
      env: {
        ...process.env,
        ...options.env,
      },
      stdio: ["pipe", "pipe", "pipe"],
    }).trimEnd();
  } catch (error) {
    if (options.allowFailure) return "";
    const err = error as { stderr?: Buffer | string; message?: string };
    const stderr = Buffer.isBuffer(err.stderr)
      ? err.stderr.toString("utf8")
      : err.stderr;
    throw new Error(stderr?.trim() || err.message || "git command failed");
  }
}

export function resolveRepo(repo: string): string {
  const root = git(repo, ["rev-parse", "--show-toplevel"]);
  return root.trim();
}

function refExists(repo: string, ref: string): boolean {
  return Boolean(git(repo, ["rev-parse", "--verify", "--quiet", ref], { allowFailure: true }));
}

function refCommit(repo: string, ref: string): string | undefined {
  if (!refExists(repo, ref)) return undefined;
  return git(repo, ["rev-parse", ref]);
}

function objectExists(repo: string, spec: string): boolean {
  try {
    execFileSync("git", ["cat-file", "-e", spec], {
      cwd: repo,
      stdio: ["ignore", "ignore", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
}

function hashText(repo: string, text: string): string {
  return git(repo, ["hash-object", "-w", "--stdin"], { input: text });
}

function stableId(content: string): string {
  const hash = createHash("sha256").update(content).digest("hex").slice(0, 12);
  const time = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  return `${time}-${hash}`;
}

function safeSegment(value: string): string {
  const safe = value
    .trim()
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean)
    .join("-")
    .replace(/[^a-zA-Z0-9._-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  if (!safe || safe === "." || safe === "..") {
    // Deterministic, so writing the same unrepresentable id twice updates one memory.
    return `id-${createHash("sha256").update(value, "utf8").digest("hex").slice(0, 12)}`;
  }
  return safe;
}

function memoryBasePath(type: string, id: string): string {
  return `memories/${safeSegment(type)}/${safeSegment(id)}`;
}

function globToRegExp(pattern: string): RegExp {
  let source = "^";
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i];
    const next = pattern[i + 1];
    if (char === "*") {
      if (next === "*") {
        const after = pattern[i + 2];
        if (after === "/") {
          source += "(?:.*/)?";
          i += 2;
        } else {
          source += ".*";
          i += 1;
        }
      } else {
        source += "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
    }
  }
  source += "$";
  return new RegExp(source);
}

function matchesGlob(filepath: string, pattern: string): boolean {
  return globToRegExp(pattern).test(filepath);
}

function writeIndexBlob(repo: string, env: NodeJS.ProcessEnv, filepath: string, content: string): void {
  const blob = hashText(repo, content);
  git(repo, ["update-index", "--add", "--cacheinfo", "100644", blob, filepath], { env });
}

function removeIndexPath(repo: string, env: NodeJS.ProcessEnv, filepath: string): void {
  git(repo, ["update-index", "--force-remove", filepath], { env, allowFailure: true });
}

function withTemporaryIndex<T>(repo: string, ref: string, fn: (env: NodeJS.ProcessEnv) => T): T {
  const dir = mkdtempSync(path.join(tmpdir(), "git-as-memory-index-"));
  const env = { GIT_INDEX_FILE: path.join(dir, "index") };
  try {
    if (refExists(repo, ref)) {
      git(repo, ["read-tree", `${ref}^{tree}`], { env });
    }
    return fn(env);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function commitIndex(repo: string, ref: string, env: NodeJS.ProcessEnv, message: string): string {
  const tree = git(repo, ["write-tree"], { env });
  const parent = refCommit(repo, ref);
  const args = ["commit-tree", tree];
  if (parent) args.push("-p", parent);
  args.push("-m", message);
  const now = new Date().toISOString();
  const commit = git(repo, args, {
    env: {
      ...env,
      GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME || "git-as-memory",
      GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL || "git-as-memory@local",
      GIT_AUTHOR_DATE: process.env.GIT_AUTHOR_DATE || now,
      GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME || "git-as-memory",
      GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL || "git-as-memory@local",
      GIT_COMMITTER_DATE: process.env.GIT_COMMITTER_DATE || now,
    },
  });

  if (parent) {
    git(repo, ["update-ref", ref, commit, parent]);
  } else {
    git(repo, ["update-ref", ref, commit]);
  }
  return commit;
}

export function initMemoryStore(repoInput: string, ref = DEFAULT_REF): string {
  const repo = resolveRepo(repoInput);
  if (objectExists(repo, `${ref}:.git-as-memory/schema.json`)) {
    return refCommit(repo, ref)!;
  }
  return withTemporaryIndex(repo, ref, (env) => {
    writeIndexBlob(
      repo,
      env,
      ".git-as-memory/schema.json",
      `${JSON.stringify(
        {
          schema_version: SCHEMA_VERSION,
          kind: "git-as-memory",
          ref,
          layout: {
            memory: "memories/<type>/<id>/memory.json",
            source: "memories/<type>/<id>/source.md",
            events: "memories/<type>/<id>/events.jsonl",
          },
        },
        null,
        2,
      )}\n`,
    );
    return commitIndex(repo, ref, env, "Initialize git-as-memory store");
  });
}

export function writeMemory(input: WriteMemoryInput): CommitResult {
  const repo = resolveRepo(input.repo);
  const ref = input.ref || DEFAULT_REF;
  const now = new Date().toISOString();
  // Store the sanitized segments in the record so record.id, list output and the path agree.
  const id = safeSegment(input.id || stableId(input.content));
  const type = safeSegment(input.type || "semantic");
  const basePath = memoryBasePath(type, id);
  const recordPath = `${basePath}/memory.json`;
  const existing = objectExists(repo, `${ref}:${recordPath}`)
    ? JSON.parse(git(repo, ["show", `${ref}:${recordPath}`])) as MemoryRecord
    : undefined;
  const record: MemoryRecord = {
    schema_version: SCHEMA_VERSION,
    id,
    type,
    content: input.content,
    tags: input.tags || existing?.tags || [],
    confidence: input.confidence ?? existing?.confidence,
    source: input.source || existing?.source,
    metadata: input.metadata || existing?.metadata || {},
    created_at: existing?.created_at || now,
    updated_at: now,
  };

  return withTemporaryIndex(repo, ref, (env) => {
    writeIndexBlob(repo, env, recordPath, `${JSON.stringify(record, null, 2)}\n`);
    if (input.sourceMarkdown !== undefined) {
      writeIndexBlob(repo, env, `${basePath}/source.md`, input.sourceMarkdown);
    }
    if (input.eventsJsonl !== undefined) {
      writeIndexBlob(repo, env, `${basePath}/events.jsonl`, input.eventsJsonl);
    }
    const message = input.message || `Memory: write ${type}/${id}`;
    const commit = commitIndex(repo, ref, env, message);
    return { commit, ref, path: recordPath, record };
  });
}

export function deleteMemory(repoInput: string, id: string, options: { ref?: string; type?: string } = {}): CommitResult {
  const repo = resolveRepo(repoInput);
  const ref = options.ref || DEFAULT_REF;
  const memory = findMemory(repo, id, { ref, includeDeleted: true, type: options.type });
  if (!memory) {
    throw new Error(`Memory not found: ${id}`);
  }
  const now = new Date().toISOString();
  const record = {
    ...memory.record,
    updated_at: now,
    deleted_at: now,
  };

  return withTemporaryIndex(repo, ref, (env) => {
    writeIndexBlob(repo, env, memory.path, `${JSON.stringify(record, null, 2)}\n`);
    const commit = commitIndex(repo, ref, env, `Memory: delete ${memory.record.type}/${memory.record.id}`);
    return { commit, ref, path: memory.path, record };
  });
}

export function purgeMemory(repoInput: string, id: string, options: { ref?: string; type?: string } = {}): string {
  const repo = resolveRepo(repoInput);
  const ref = options.ref || DEFAULT_REF;
  const memory = findMemory(repo, id, { ref, includeDeleted: true, type: options.type });
  if (!memory) {
    throw new Error(`Memory not found: ${id}`);
  }
  const basePath = memory.path.replace(/\/memory\.json$/, "");
  return withTemporaryIndex(repo, ref, (env) => {
    removeIndexPath(repo, env, `${basePath}/memory.json`);
    removeIndexPath(repo, env, `${basePath}/source.md`);
    removeIndexPath(repo, env, `${basePath}/events.jsonl`);
    return commitIndex(repo, ref, env, `Memory: purge ${memory.record.type}/${memory.record.id}`);
  });
}

export function listMemories(input: ReadOptions): MemoryWithFiles[] {
  const repo = resolveRepo(input.repo);
  const ref = input.ref || DEFAULT_REF;
  if (!refExists(repo, ref)) return [];
  const files = listRefPaths({ repo, ref, pattern: "**/memory.json" });
  return files
    .map((filepath) => readMemoryAtPath(repo, ref, filepath))
    .filter((memory): memory is MemoryWithFiles => Boolean(memory))
    .filter((memory) => input.includeDeleted || !memory.record.deleted_at)
    .sort((a, b) => b.record.updated_at.localeCompare(a.record.updated_at));
}

export function listRefPaths(input: ReadOptions & { pattern?: string }): string[] {
  const repo = resolveRepo(input.repo);
  const ref = input.ref || DEFAULT_REF;
  if (!refExists(repo, ref)) return [];
  const pattern = input.pattern || "**";
  return git(repo, ["ls-tree", "-r", "--name-only", ref])
    .split("\n")
    .filter(Boolean)
    .filter((filepath) => matchesGlob(filepath, pattern));
}

export function readRefFile(input: { repo: string; ref?: string; path: string }): string {
  const repo = resolveRepo(input.repo);
  const ref = input.ref || DEFAULT_REF;
  if (!objectExists(repo, `${ref}:${input.path}`)) {
    throw new Error(`Path not found in ${ref}: ${input.path}`);
  }
  return git(repo, ["show", `${ref}:${input.path}`]);
}

function readMemoryAtPath(repo: string, ref: string, filepath: string): MemoryWithFiles | undefined {
  try {
    const record = JSON.parse(git(repo, ["show", `${ref}:${filepath}`])) as MemoryRecord;
    const basePath = filepath.replace(/\/memory\.json$/, "");
    const sourcePath = `${basePath}/source.md`;
    const eventsPath = `${basePath}/events.jsonl`;
    const sourceMarkdown = objectExists(repo, `${ref}:${sourcePath}`)
      ? git(repo, ["show", `${ref}:${sourcePath}`])
      : undefined;
    const eventsJsonl = objectExists(repo, `${ref}:${eventsPath}`)
      ? git(repo, ["show", `${ref}:${eventsPath}`])
      : undefined;
    return { record, path: filepath, sourceMarkdown, eventsJsonl };
  } catch {
    return undefined;
  }
}

export function findMemory(
  repoInput: string,
  id: string,
  options: { ref?: string; includeDeleted?: boolean; type?: string } = {},
): MemoryWithFiles | undefined {
  const repo = resolveRepo(repoInput);
  const ref = options.ref || DEFAULT_REF;
  if (options.type) {
    const filepath = `${memoryBasePath(options.type, id)}/memory.json`;
    const memory = objectExists(repo, `${ref}:${filepath}`)
      ? readMemoryAtPath(repo, ref, filepath)
      : undefined;
    if (!memory || (!options.includeDeleted && memory.record.deleted_at)) return undefined;
    return memory;
  }
  // Compare sanitized forms: records written before 0.1.3 hold the raw id.
  const wanted = safeSegment(id);
  return listMemories({ repo, ref, includeDeleted: options.includeDeleted }).find(
    (memory) => safeSegment(memory.record.id) === wanted,
  );
}

export function searchMemories(input: ReadOptions & { query: string }): MemoryWithFiles[] {
  const terms = input.query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  return listMemories(input).filter((memory) => {
    const haystack = [
      memory.record.id,
      memory.record.type,
      memory.record.content,
      memory.record.tags.join(" "),
      JSON.stringify(memory.record.metadata),
      memory.sourceMarkdown || "",
    ].join("\n").toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

export function globMemories(
  input: ReadOptions & {
    pattern?: string;
    files?: boolean;
  },
): MemoryGlobEntry[] {
  const repo = resolveRepo(input.repo);
  const ref = input.ref || DEFAULT_REF;
  const pattern = input.pattern || "*";
  return listMemories({ repo, ref, includeDeleted: input.includeDeleted })
    .map((memory) => {
      const key = `${memory.record.type}/${memory.record.id}`;
      return {
        key,
        type: memory.record.type,
        id: memory.record.id,
        path: memory.path,
      };
    })
    .filter((entry) => matchesGlob(entry.key, pattern) || matchesGlob(entry.id, pattern))
    .map((entry) => {
      if (!input.files) return entry;
      const basePath = entry.path.replace(/\/memory\.json$/, "");
      return {
        ...entry,
        files: listRefPaths({ repo, ref, pattern: `${basePath}/**` }),
      };
    });
}

export function memoryHistory(
  repoInput: string,
  id: string,
  options: { ref?: string; type?: string } = {},
): Array<{ commit: string; date: string; subject: string }> {
  const repo = resolveRepo(repoInput);
  const ref = options.ref || DEFAULT_REF;
  const memory = findMemory(repo, id, { ref, includeDeleted: true, type: options.type });
  if (!memory) return [];
  const out = git(repo, ["log", "--format=%H%x09%aI%x09%s", ref, "--", memory.path], {
    allowFailure: true,
  });
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [commit, date, ...subject] = line.split("\t");
      return { commit, date, subject: subject.join("\t") };
    });
}

export function readTextFile(filepath: string): string {
  return readFileSync(filepath, "utf8");
}
