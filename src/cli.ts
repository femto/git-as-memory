#!/usr/bin/env node
import {
  DEFAULT_REF,
  deleteMemory,
  findMemory,
  globMemories,
  initMemoryStore,
  listMemories,
  memoryHistory,
  purgeMemory,
  readTextFile,
  searchMemories,
  writeMemory,
} from "./gitMemory.js";

interface ParsedArgs {
  command?: string;
  positionals: string[];
  flags: Record<string, string | boolean | string[]>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const [command, ...rest] = argv;
  const flags: ParsedArgs["flags"] = {};
  const positionals: string[] = [];
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const key = arg.slice(2, eq > -1 ? eq : undefined);
    const value = eq > -1 ? arg.slice(eq + 1) : rest[i + 1]?.startsWith("--") || rest[i + 1] === undefined ? true : rest[++i];
    if (flags[key] === undefined) {
      flags[key] = value;
    } else if (Array.isArray(flags[key])) {
      (flags[key] as string[]).push(String(value));
    } else {
      flags[key] = [String(flags[key]), String(value)];
    }
  }
  return { command, positionals, flags };
}

function flagString(flags: ParsedArgs["flags"], name: string, fallback?: string): string | undefined {
  const value = flags[name];
  if (value === undefined || value === false) return fallback;
  if (value === true) return fallback;
  if (Array.isArray(value)) return value[value.length - 1];
  return value;
}

function flagStrings(flags: ParsedArgs["flags"], name: string): string[] {
  const value = flags[name];
  if (value === undefined || value === false || value === true) return [];
  return Array.isArray(value) ? value.map(String) : [String(value)];
}

function flagBool(flags: ParsedArgs["flags"], name: string): boolean {
  return flags[name] === true || flags[name] === "true";
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function usage(): void {
  console.log(`git-as-memory

Usage:
  gam init [--repo .] [--ref ${DEFAULT_REF}]
  gam write <content> [--repo .] [--type semantic] [--id id] [--tag tag] [--source text]
  gam write --stdin [--source-file context.md] [--events-file events.jsonl]
  gam list [--repo .] [--all] [--json]
  gam glob [pattern] [--repo .] [--files] [--json]
  gam read <id|type/id> [--repo .] [--json]
  gam show <id> [--repo .] [--type semantic] [--json]
  gam search <query> [--repo .] [--json]
  gam history <id> [--repo .] [--type semantic] [--json]
  gam delete <id> [--repo .] [--type semantic]
  gam purge <id> [--repo .] [--type semantic]

Storage:
  ${DEFAULT_REF}
  memories/<type>/<id>/memory.json
  memories/<type>/<id>/source.md
  memories/<type>/<id>/events.jsonl
`);
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  const command = parsed.command;
  const repo = flagString(parsed.flags, "repo", process.cwd())!;
  const ref = flagString(parsed.flags, "ref", DEFAULT_REF)!;
  const json = flagBool(parsed.flags, "json");

  if (!command || command === "--help" || command === "-h" || command === "help") {
    usage();
    return;
  }

  if (command === "init") {
    const commit = initMemoryStore(repo, ref);
    printJson({ ok: true, ref, commit });
    return;
  }

  if (command === "write") {
    const content = flagBool(parsed.flags, "stdin")
      ? await readStdin()
      : parsed.positionals.join(" ");
    if (!content.trim()) {
      throw new Error("Missing memory content. Pass text or use --stdin.");
    }
    const metadataRaw = flagString(parsed.flags, "metadata");
    const result = writeMemory({
      repo,
      ref,
      id: flagString(parsed.flags, "id"),
      type: flagString(parsed.flags, "type", "semantic"),
      content,
      tags: flagStrings(parsed.flags, "tag"),
      confidence: flagString(parsed.flags, "confidence")
        ? Number(flagString(parsed.flags, "confidence"))
        : undefined,
      sourceMarkdown: flagString(parsed.flags, "source")
        || (flagString(parsed.flags, "source-file")
          ? readTextFile(flagString(parsed.flags, "source-file")!)
          : undefined),
      eventsJsonl: flagString(parsed.flags, "events-file")
        ? readTextFile(flagString(parsed.flags, "events-file")!)
        : undefined,
      metadata: metadataRaw ? JSON.parse(metadataRaw) as Record<string, unknown> : undefined,
      message: flagString(parsed.flags, "message"),
    });
    printJson({ ok: true, ...result });
    return;
  }

  if (command === "list") {
    const memories = listMemories({ repo, ref, includeDeleted: flagBool(parsed.flags, "all") });
    if (json) {
      printJson(memories);
    } else {
      for (const memory of memories) {
        const deleted = memory.record.deleted_at ? " deleted" : "";
        console.log(`${memory.record.id}\t${memory.record.type}${deleted}\t${memory.record.updated_at}\t${memory.record.content}`);
      }
    }
    return;
  }

  if (command === "glob") {
    const pattern = parsed.positionals[0] || "*";
    const entries = globMemories({
      repo,
      ref,
      pattern,
      files: flagBool(parsed.flags, "files"),
      includeDeleted: flagBool(parsed.flags, "all"),
    });
    if (json) {
      printJson(entries);
    } else if (flagBool(parsed.flags, "files")) {
      for (const entry of entries) {
        for (const file of entry.files || []) {
          console.log(file);
        }
      }
    } else {
      for (const entry of entries) {
        console.log(entry.key);
      }
    }
    return;
  }

  if (command === "show" || command === "read") {
    const idArg = parsed.positionals[0];
    // Split `type/id` at the first slash only, and only when --type was not given (matches the Python CLI).
    const explicitType = flagString(parsed.flags, "type");
    const slash = !explicitType && idArg ? idArg.indexOf("/") : -1;
    const [typeFromKey, id] = slash >= 0 ? [idArg.slice(0, slash), idArg.slice(slash + 1)] : [undefined, idArg];
    if (!id) throw new Error("Missing memory id.");
    const memory = findMemory(repo, id, {
      ref,
      includeDeleted: flagBool(parsed.flags, "all"),
      type: flagString(parsed.flags, "type", typeFromKey),
    });
    if (!memory) throw new Error(`Memory not found: ${idArg}`);
    if (json) {
      printJson(memory);
    } else {
      console.log(`# ${memory.record.id}`);
      console.log(`type: ${memory.record.type}`);
      console.log(`updated: ${memory.record.updated_at}`);
      if (memory.record.tags.length) console.log(`tags: ${memory.record.tags.join(", ")}`);
      if (memory.record.deleted_at) console.log(`deleted: ${memory.record.deleted_at}`);
      console.log("");
      console.log(memory.record.content);
      if (memory.sourceMarkdown) {
        console.log("\n## Source\n");
        console.log(memory.sourceMarkdown);
      }
    }
    return;
  }

  if (command === "search") {
    const query = parsed.positionals.join(" ");
    if (!query) throw new Error("Missing search query.");
    const results = searchMemories({
      repo,
      ref,
      query,
      includeDeleted: flagBool(parsed.flags, "all"),
    });
    if (json) {
      printJson(results);
    } else {
      for (const memory of results) {
        console.log(`${memory.record.id}\t${memory.record.type}\t${memory.record.updated_at}\t${memory.record.content}`);
      }
    }
    return;
  }

  if (command === "history") {
    const id = parsed.positionals[0];
    if (!id) throw new Error("Missing memory id.");
    const history = memoryHistory(repo, id, { ref, type: flagString(parsed.flags, "type") });
    if (json) {
      printJson(history);
    } else {
      for (const item of history) {
        console.log(`${item.commit.slice(0, 12)}\t${item.date}\t${item.subject}`);
      }
    }
    return;
  }

  if (command === "delete") {
    const id = parsed.positionals[0];
    if (!id) throw new Error("Missing memory id.");
    const result = deleteMemory(repo, id, { ref, type: flagString(parsed.flags, "type") });
    printJson({ ok: true, ...result });
    return;
  }

  if (command === "purge") {
    const id = parsed.positionals[0];
    if (!id) throw new Error("Missing memory id.");
    const commit = purgeMemory(repo, id, { ref, type: flagString(parsed.flags, "type") });
    printJson({ ok: true, ref, commit });
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`git-as-memory: ${message}`);
  process.exitCode = 1;
});
