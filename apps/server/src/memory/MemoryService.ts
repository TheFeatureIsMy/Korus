import {
  McpServerName,
  type MemoryDeleteInput,
  type MemoryEntry,
  MemoryError,
  MemoryId,
  type MemoryKind,
  type MemoryListInput,
  type MemoryScope,
  type MemorySearchInput,
  type MemorySearchResult,
  type MemoryStatus,
  type MemoryUpsertInput,
  type ProjectId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";

const CODEBASE_MEMORY_SERVER_NAME = McpServerName.make("codebase-memory");

const FrontmatterSchema = Schema.Struct({
  id: MemoryId,
  title: TrimmedNonEmptyString,
  scope: Schema.Literals(["global", "project"]),
  projectId: Schema.NullOr(Schema.String),
  kind: Schema.Literals(["preference", "knowledge", "decision", "runbook", "snippet"]),
  tags: Schema.Array(TrimmedNonEmptyString),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});

const decodeFrontmatterJson = Schema.decodeUnknownOption(Schema.fromJsonString(FrontmatterSchema));

export interface MemoryServiceShape {
  readonly getStatus: Effect.Effect<MemoryStatus, MemoryError>;
  readonly list: (input: MemoryListInput) => Effect.Effect<ReadonlyArray<MemoryEntry>, MemoryError>;
  readonly search: (
    input: MemorySearchInput,
  ) => Effect.Effect<ReadonlyArray<MemorySearchResult>, MemoryError>;
  readonly get: (id: MemoryId) => Effect.Effect<MemoryEntry | null, MemoryError>;
  readonly upsert: (input: MemoryUpsertInput) => Effect.Effect<MemoryEntry, MemoryError>;
  readonly delete: (input: MemoryDeleteInput) => Effect.Effect<boolean, MemoryError>;
  readonly registerCodebaseMemory: Effect.Effect<MemoryStatus, MemoryError>;
}

const defaultUnavailableStatus = (): MemoryStatus => ({
  memoryDir: "",
  totalEntries: 0,
  codebaseMemoryAvailable: false,
  codebaseMemoryBinaryPath: null,
  codebaseMemoryRegistered: false,
});

export class MemoryService extends Context.Reference<MemoryServiceShape>(
  "t3/memory/MemoryService",
  {
    defaultValue: () => ({
      getStatus: Effect.succeed(defaultUnavailableStatus()),
      list: () => Effect.succeed([]),
      search: () => Effect.succeed([]),
      get: () => Effect.succeed(null),
      upsert: () => Effect.fail(new MemoryError({ detail: "Memory service is not mounted." })),
      delete: () => Effect.succeed(false),
      registerCodebaseMemory: Effect.fail(
        new MemoryError({ detail: "Memory service is not mounted." }),
      ),
    }),
  },
) {}

function codebaseMemoryBinaryName(platform: string): string {
  return platform === "win32" ? "codebase-memory-mcp.exe" : "codebase-memory-mcp";
}

function serializeMarkdownEntry(entry: MemoryEntry): string {
  const meta = {
    id: entry.id,
    title: entry.title,
    scope: entry.scope,
    projectId: entry.projectId,
    kind: entry.kind,
    tags: entry.tags,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
  return `---\n${JSON.stringify(meta, null, 2)}\n---\n\n${entry.content}\n`;
}

function parseMarkdownEntry(raw: string): MemoryEntry | null {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n*([\s\S]*)$/);
  if (!match) return null;
  const metaJson = match[1]?.trim();
  const body = (match[2] ?? "").trimEnd();
  if (!metaJson) return null;
  const decoded = decodeFrontmatterJson(metaJson);
  if (decoded._tag === "None") return null;
  const meta = decoded.value;
  return {
    id: meta.id,
    title: meta.title,
    scope: meta.scope,
    projectId: meta.projectId as ProjectId | null,
    kind: meta.kind,
    tags: meta.tags,
    content: body,
    createdAt: meta.createdAt as MemoryEntry["createdAt"],
    updatedAt: meta.updatedAt as MemoryEntry["updatedAt"],
  };
}

interface IndexedMemoryEntry {
  readonly entry: MemoryEntry;
  readonly titleLower: string;
  readonly tagsLower: ReadonlyArray<string>;
  readonly contentLower: string;
}

const DEFAULT_LIST_LIMIT = 200;
const BINARY_CACHE_TTL_MS = 60_000;

function indexEntry(entry: MemoryEntry): IndexedMemoryEntry {
  return {
    entry,
    titleLower: entry.title.toLowerCase(),
    tagsLower: entry.tags.map((t) => t.toLowerCase()),
    contentLower: entry.content.toLowerCase(),
  };
}

function tokenize(text: string): ReadonlyArray<string> {
  const tokens: Array<string> = [];
  const seen = new Set<string>();
  const addToken = (token: string) => {
    if (token.length > 0 && !seen.has(token)) {
      seen.add(token);
      tokens.push(token);
    }
  };
  const segments = text.toLowerCase().match(/[a-z0-9_-]+|[\u4e00-\u9fff]+/gu) ?? [];
  for (const segment of segments) {
    if (/^[\u4e00-\u9fff]+$/u.test(segment)) {
      if (segment.length === 1) {
        addToken(segment);
      } else {
        for (let i = 0; i < segment.length - 1; i += 1) {
          addToken(segment.slice(i, i + 2));
        }
      }
    } else {
      addToken(segment);
    }
  }
  return tokens;
}

function buildSnippet(content: string, query: string, tokens: ReadonlyArray<string>): string {
  const normalized = content.replace(/\s+/g, " ").trim();
  if (normalized.length <= 180) return normalized;
  const lower = normalized.toLowerCase();
  const qLower = query.trim().toLowerCase();
  let idx = qLower.length > 0 ? lower.indexOf(qLower) : -1;
  if (idx < 0) {
    for (const token of tokens) {
      idx = lower.indexOf(token);
      if (idx >= 0) break;
    }
  }
  if (idx < 0) return `${normalized.slice(0, 180)}…`;
  const start = Math.max(0, idx - 60);
  const end = Math.min(normalized.length, idx + 120);
  return `${start > 0 ? "…" : ""}${normalized.slice(start, end)}${end < normalized.length ? "…" : ""}`;
}

function scoreEntry(
  indexed: IndexedMemoryEntry,
  query: string,
  tokens: ReadonlyArray<string>,
): number {
  if (tokens.length === 0) return 1;
  const { titleLower, tagsLower, contentLower } = indexed;
  const qLower = query.trim().toLowerCase();

  let score = 0;
  if (qLower.length > 0) {
    if (titleLower.includes(qLower)) score += 12;
    if (contentLower.includes(qLower)) score += 6;
  }
  for (const token of tokens) {
    if (titleLower.includes(token)) score += 5;
    if (tagsLower.some((tag) => tag.includes(token))) score += 4;
    if (contentLower.includes(token)) score += 2;
  }
  return score;
}

function slugifyId(title: string, randomSuffix: string): MemoryId {
  const ascii = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const base = ascii.length > 0 ? `${ascii}-${randomSuffix}` : `mem-${randomSuffix}`;
  return MemoryId.make(base);
}

export const make = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;
  const settingsService = yield* ServerSettings.ServerSettingsService;

  const memoryDir = path.join(serverConfig.stateDir, "memory");
  const initMarkerPath = path.join(memoryDir, ".codebase-memory-initialized");
  const writeLock = yield* Semaphore.make(1);

  const provideFs = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );

  const randomSuffix = Effect.map(random.randomBytes(4), (bytes) =>
    Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""),
  );

  const binaryCacheRef = yield* Ref.make<
    Option.Option<{ readonly path: string | null; readonly expiresAtMs: number }>
  >(Option.none());

  const resolveCodebaseMemoryBinaryUncached = Effect.gen(function* () {
    const binName = codebaseMemoryBinaryName(platform);
    const candidates: string[] = [];
    if (env.T3CODE_CODEBASE_MEMORY_BIN?.trim()) {
      candidates.push(env.T3CODE_CODEBASE_MEMORY_BIN.trim());
    }
    candidates.push(path.join(serverConfig.stateDir, "sidecars", binName));
    candidates.push(path.join(serverConfig.stateDir, "sidecars", "codebase-memory-mcp", binName));
    if (typeof import.meta.dirname === "string") {
      candidates.push(
        path.resolve(import.meta.dirname, "../../../../../.sidecars/codebase-memory-mcp", binName),
      );
      candidates.push(
        path.resolve(import.meta.dirname, "../../../../.sidecars/codebase-memory-mcp", binName),
      );
    }
    const delimiter = platform === "win32" ? ";" : ":";
    for (const dir of (env.PATH ?? "").split(delimiter)) {
      if (dir.trim().length > 0) {
        candidates.push(path.join(dir.trim(), binName));
      }
    }
    for (const candidate of candidates) {
      const info = yield* fs.stat(candidate).pipe(Effect.option);
      if (info._tag === "Some" && info.value.type === "File") {
        return candidate;
      }
    }
    return null;
  });

  const resolveCodebaseMemoryBinary = Effect.gen(function* () {
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const cached = yield* Ref.get(binaryCacheRef);
    if (Option.isSome(cached) && cached.value.expiresAtMs > nowMs) {
      return cached.value.path;
    }
    const resolved = yield* resolveCodebaseMemoryBinaryUncached;
    yield* Ref.set(binaryCacheRef, Option.some({ path: resolved, expiresAtMs: nowMs + BINARY_CACHE_TTL_MS }));
    return resolved;
  });

  const loadAllEntries = Effect.gen(function* () {
    yield* fs
      .makeDirectory(memoryDir, { recursive: true })
      .pipe(
        Effect.mapError(
          (cause) => new MemoryError({ detail: "Failed to prepare memory dir.", cause }),
        ),
      );
    const names = yield* fs
      .readDirectory(memoryDir)
      .pipe(
        Effect.mapError(
          (cause) => new MemoryError({ detail: "Failed to read memory dir.", cause }),
        ),
      );
    const entries: IndexedMemoryEntry[] = [];
    for (const name of names) {
      if (!name.endsWith(".md")) continue;
      const raw = yield* fs.readFileString(path.join(memoryDir, name)).pipe(Effect.option);
      if (raw._tag === "None") continue;
      const parsed = parseMarkdownEntry(raw.value);
      if (parsed !== null) {
        entries.push(indexEntry(parsed));
      }
    }
    entries.sort((a, b) => b.entry.updatedAt.localeCompare(a.entry.updatedAt));
    return entries;
  });

  const initialEntries = yield* loadAllEntries.pipe(
    Effect.orElseSucceed(() => [] as IndexedMemoryEntry[]),
  );
  const entriesRef = yield* Ref.make<ReadonlyArray<IndexedMemoryEntry>>(initialEntries);

  const isCodebaseMemoryRegistered = Effect.gen(function* () {
    const settings = yield* settingsService.getSettings.pipe(Effect.option);
    if (settings._tag === "None") return false;
    return settings.value.mcpServers[CODEBASE_MEMORY_SERVER_NAME]?.enabled === true;
  });

  const registerCodebaseMemoryInternal = Effect.gen(function* () {
    yield* Ref.set(binaryCacheRef, Option.none());
    const binaryPath = yield* resolveCodebaseMemoryBinary;
    if (!binaryPath) {
      return yield* new MemoryError({
        detail: "codebase-memory-mcp binary not found on this machine.",
      });
    }
    yield* settingsService
      .updateSettings({
        mcpServers: {
          [CODEBASE_MEMORY_SERVER_NAME]: {
            enabled: true,
            transport: {
              type: "stdio",
              command: binaryPath,
              args: [],
              env: [],
            },
          },
        },
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new MemoryError({
              detail: "Failed to register codebase-memory MCP server.",
              cause,
            }),
        ),
      );
    yield* provideFs(
      writeFileStringAtomically({ filePath: initMarkerPath, contents: binaryPath }),
    ).pipe(Effect.ignore);
    return yield* getStatus;
  });

  const getStatus: Effect.Effect<MemoryStatus, MemoryError> = Effect.gen(function* () {
    const entries = yield* Ref.get(entriesRef);
    const binaryPath = yield* resolveCodebaseMemoryBinary;
    const registered = yield* isCodebaseMemoryRegistered;
    return {
      memoryDir,
      totalEntries: entries.length,
      codebaseMemoryAvailable: binaryPath !== null,
      codebaseMemoryBinaryPath: binaryPath,
      codebaseMemoryRegistered: registered,
    };
  });

  const filterEntries = (
    entries: ReadonlyArray<IndexedMemoryEntry>,
    filter: {
      readonly scope?: MemoryScope | undefined;
      readonly projectId?: ProjectId | null | undefined;
      readonly kind?: MemoryKind | undefined;
    },
  ) =>
    entries.filter(({ entry }) => {
      if (filter.scope !== undefined && entry.scope !== filter.scope) return false;
      if (filter.kind !== undefined && entry.kind !== filter.kind) return false;
      if (filter.projectId !== undefined && filter.projectId !== null) {
        if (entry.scope === "project" && entry.projectId !== filter.projectId) return false;
      }
      return true;
    });

  const list = Effect.fn("MemoryService.list")(function* (input: MemoryListInput) {
    const entries = yield* Ref.get(entriesRef);
    const limit = input.limit ?? DEFAULT_LIST_LIMIT;
    return filterEntries(entries, input)
      .slice(0, limit)
      .map((item) => item.entry);
  });

  const search = Effect.fn("MemoryService.search")(function* (input: MemorySearchInput) {
    const entries = filterEntries(yield* Ref.get(entriesRef), input);
    const tokens = tokenize(input.query);
    const limit = input.limit ?? 10;
    const scored = entries
      .map((indexed): MemorySearchResult | null => {
        const score = scoreEntry(indexed, input.query, tokens);
        if (tokens.length > 0 && score <= 0) return null;
        return {
          entry: indexed.entry,
          score,
          snippet: buildSnippet(indexed.entry.content, input.query, tokens),
        };
      })
      .filter((item): item is MemorySearchResult => item !== null)
      .toSorted((a, b) => b.score - a.score)
      .slice(0, limit);
    return scored;
  });

  const get = Effect.fn("MemoryService.get")(function* (id: MemoryId) {
    const entries = yield* Ref.get(entriesRef);
    return entries.find((item) => item.entry.id === id)?.entry ?? null;
  });

  const upsert = Effect.fn("MemoryService.upsert")(function* (input: MemoryUpsertInput) {
    return yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        yield* fs
          .makeDirectory(memoryDir, { recursive: true })
          .pipe(
            Effect.mapError(
              (cause) => new MemoryError({ detail: "Failed to create memory directory.", cause }),
            ),
          );
        const now = DateTime.formatIso(yield* DateTime.now);
        const existingEntries = yield* Ref.get(entriesRef);
        const id = input.id ?? slugifyId(input.title, yield* randomSuffix);
        const existing = existingEntries.find((item) => item.entry.id === id)?.entry;
        const entry: MemoryEntry = {
          id,
          title: input.title,
          scope: input.scope,
          projectId:
            input.scope === "project" ? (input.projectId ?? existing?.projectId ?? null) : null,
          kind: input.kind,
          tags: input.tags ?? existing?.tags ?? [],
          content: input.content,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        };
        const filePath = path.join(memoryDir, `${id}.md`);
        yield* provideFs(
          writeFileStringAtomically({
            filePath,
            contents: serializeMarkdownEntry(entry),
          }),
        ).pipe(
          Effect.mapError(
            (cause) => new MemoryError({ detail: "Failed to save memory file.", cause }),
          ),
        );
        const nextEntries = [
          indexEntry(entry),
          ...existingEntries.filter((e) => e.entry.id !== id),
        ].toSorted((a, b) => b.entry.updatedAt.localeCompare(a.entry.updatedAt));
        yield* Ref.set(entriesRef, nextEntries);
        return entry;
      }),
    );
  });

  const remove = Effect.fn("MemoryService.delete")(function* (input: MemoryDeleteInput) {
    return yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const filePath = path.join(memoryDir, `${input.id}.md`);
        const existed = yield* fs.exists(filePath).pipe(Effect.orElseSucceed(() => false));
        if (existed) {
          yield* fs
            .remove(filePath)
            .pipe(
              Effect.mapError(
                (cause) => new MemoryError({ detail: "Failed to delete memory file.", cause }),
              ),
            );
        }
        yield* Ref.update(entriesRef, (entries) =>
          entries.filter((item) => item.entry.id !== input.id),
        );
        return existed;
      }),
    );
  });

  return {
    getStatus,
    list,
    search,
    get,
    upsert,
    delete: remove,
    registerCodebaseMemory: registerCodebaseMemoryInternal,
  } satisfies MemoryServiceShape;
});

export const layer = Layer.effect(MemoryService, make).pipe(Layer.provide(NodeCrypto.layer));
