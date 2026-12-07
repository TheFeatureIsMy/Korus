import {
  MemoryEntry,
  MemoryId,
  MemoryKind,
  MemoryScope,
  MemorySearchResult,
  OrchestratorMcpFailure,
  ProjectId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import * as MemoryService from "../../../memory/MemoryService.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ThreadCommandExecutor.ThreadCommandExecutor,
    MemoryService.MemoryService,
  ],
};

const MemorySearchTool = Tool.make("t3_memory_search", {
  ...shared,
  description: "Search local persistent memory & knowledge base entries.",
  parameters: Schema.Struct({
    query: Schema.String,
    scope: Schema.optionalKey(MemoryScope),
    projectId: Schema.optionalKey(Schema.NullOr(ProjectId)),
    kind: Schema.optionalKey(MemoryKind),
    limit: Schema.optionalKey(Schema.Int),
  }),
  success: Schema.Struct({
    results: Schema.Array(MemorySearchResult),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const MemoryReadTool = Tool.make("t3_memory_read", {
  ...shared,
  description: "Read a local memory entry by id.",
  parameters: Schema.Struct({
    id: MemoryId,
  }),
  success: Schema.Struct({
    entry: Schema.NullOr(MemoryEntry),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const MemorySaveTool = Tool.make("t3_memory_save", {
  ...shared,
  description: "Create or update a local memory or knowledge base entry.",
  parameters: Schema.Struct({
    id: Schema.optionalKey(MemoryId),
    title: Schema.String,
    scope: Schema.optionalKey(MemoryScope),
    projectId: Schema.optionalKey(Schema.NullOr(ProjectId)),
    kind: Schema.optionalKey(MemoryKind),
    tags: Schema.optionalKey(Schema.Array(Schema.String)),
    content: Schema.String,
  }),
  success: Schema.Struct({
    entry: MemoryEntry,
  }),
}).annotate(Tool.Destructive, false);

const MemoryDeleteTool = Tool.make("t3_memory_delete", {
  ...shared,
  description: "Delete a local memory entry by id.",
  parameters: Schema.Struct({
    id: MemoryId,
  }),
  success: Schema.Struct({
    deleted: Schema.Boolean,
  }),
}).annotate(Tool.Destructive, true);

export const MemoryToolkit = Toolkit.make(
  MemorySearchTool,
  MemoryReadTool,
  MemorySaveTool,
  MemoryDeleteTool,
);
