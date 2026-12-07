import { OrchestratorMcpFailure, TrimmedNonEmptyString } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as MemoryService from "../../../memory/MemoryService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { MemoryToolkit } from "./tools.ts";

const decodeTrimmed = Schema.decodeUnknownEffect(TrimmedNonEmptyString);

export const layer = McpToolAccess.toLayer(MemoryToolkit, {
  t3_memory_search: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const memory = yield* MemoryService.MemoryService;
      const results = yield* memory
        .search(input)
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
          ),
        );
      return { results };
    }),
  ),
  t3_memory_read: McpToolAccess.reads(({ id }) =>
    Effect.gen(function* () {
      const memory = yield* MemoryService.MemoryService;
      const entry = yield* memory
        .get(id)
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
          ),
        );
      return { entry };
    }),
  ),
  t3_memory_save: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const memory = yield* MemoryService.MemoryService;
      const title = yield* decodeTrimmed(input.title).pipe(
        Effect.mapError(
          () =>
            new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "Title cannot be empty.",
            }),
        ),
      );
      const tags = yield* Effect.forEach(input.tags ?? [], (tag) =>
        decodeTrimmed(tag).pipe(
          Effect.mapError(
            () =>
              new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "Tags cannot be empty.",
              }),
          ),
        ),
      );
      const entry = yield* memory
        .upsert({
          ...(input.id === undefined ? {} : { id: input.id }),
          title,
          scope: input.scope ?? "global",
          ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
          kind: input.kind ?? "knowledge",
          tags,
          content: input.content,
        })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
          ),
        );
      return { entry };
    }),
  ),
  t3_memory_delete: McpToolAccess.writes(({ id }) =>
    Effect.gen(function* () {
      const memory = yield* MemoryService.MemoryService;
      const deleted = yield* memory
        .delete({ id })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
          ),
        );
      return { deleted };
    }),
  ),
});
