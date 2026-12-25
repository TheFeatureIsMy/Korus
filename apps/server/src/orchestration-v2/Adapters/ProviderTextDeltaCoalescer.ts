import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

export interface ProviderTextDeltaUpdate {
  readonly turnId: string;
  readonly itemId: string;
  readonly text: string;
  readonly completed: boolean;
  readonly discarded?: true;
}

export interface ProviderTextDeltaCoalescer {
  readonly append: (input: {
    readonly turnId: string;
    readonly itemId: string;
    readonly delta: string;
  }) => Effect.Effect<void>;
  readonly complete: (input: {
    readonly turnId: string;
    readonly itemId: string;
    readonly finalText?: string;
    readonly emitEmpty?: boolean;
  }) => Effect.Effect<string>;
  readonly flushTurn: (
    turnId: string,
    discardItem?: (itemId: string) => boolean,
  ) => Effect.Effect<void>;
}

interface BufferedProviderText {
  readonly turnId: string;
  readonly itemId: string;
  baseText: string;
  chunks: Array<string>;
  dirty: boolean;
}

function providerTextBufferKey(turnId: string, itemId: string): string {
  return `${turnId}\u0000${itemId}`;
}

function materializeBufferedText(entry: BufferedProviderText): string {
  if (entry.chunks.length === 0) return entry.baseText;
  if (entry.chunks.length === 1) {
    entry.baseText = `${entry.baseText}${entry.chunks[0]}`;
  } else {
    entry.baseText = entry.baseText.length === 0
      ? entry.chunks.join("")
      : `${entry.baseText}${entry.chunks.join("")}`;
  }
  entry.chunks.length = 0;
  return entry.baseText;
}

export const makeProviderTextDeltaCoalescer = Effect.fn("makeProviderTextDeltaCoalescer")(
  function* (input: {
    readonly flushIntervalMs: number;
    readonly emit: (update: ProviderTextDeltaUpdate) => Effect.Effect<void>;
  }): Effect.fn.Return<ProviderTextDeltaCoalescer, never, Scope.Scope> {
    // Guarded by flushLock; mutating in place avoids O(n) Map cloning and string copying per token.
    const buffered = new Map<string, BufferedProviderText>();
    const flushScheduled = yield* Ref.make(false);
    const flushLock = yield* Semaphore.make(1);
    const coalescerScope = yield* Effect.scope;

    const drain = (options: {
      readonly predicate: (message: BufferedProviderText) => boolean;
      readonly completed: boolean;
      readonly onlyDirty: boolean;
      readonly releaseSchedule?: boolean;
      readonly discardItem?: (itemId: string) => boolean;
    }) =>
      flushLock.withPermit(
        Effect.gen(function* () {
          const updates: Array<ProviderTextDeltaUpdate> = [];
          const drainedKeys: Array<string> = [];
          for (const [key, message] of buffered) {
            if (!options.predicate(message) || (options.onlyDirty && !message.dirty)) {
              continue;
            }
            const discarded = options.discardItem?.(message.itemId) === true;
            const text = discarded ? "" : materializeBufferedText(message);
            updates.push({
              turnId: message.turnId,
              itemId: message.itemId,
              text,
              completed: options.completed,
              ...(discarded ? { discarded: true as const } : {}),
            });
            drainedKeys.push(key);
          }
          const emitUpdates = Effect.forEach(updates, input.emit, { discard: true });
          yield* options.releaseSchedule === true
            ? emitUpdates.pipe(Effect.ensuring(Ref.set(flushScheduled, false)))
            : emitUpdates;
          for (const key of drainedKeys) {
            if (options.completed) {
              buffered.delete(key);
            } else {
              const entry = buffered.get(key);
              if (entry !== undefined) {
                entry.dirty = false;
              }
            }
          }
        }),
      );

    const flushDirty = drain({
      predicate: () => true,
      completed: false,
      onlyDirty: true,
      releaseSchedule: true,
    });

    return {
      append: ({ turnId, itemId, delta }) =>
        delta.length === 0
          ? Effect.void
          : Effect.uninterruptible(
              Effect.gen(function* () {
                const shouldSchedule = yield* flushLock.withPermit(
                  Effect.gen(function* () {
                    const key = providerTextBufferKey(turnId, itemId);
                    const existing = buffered.get(key);
                    if (existing !== undefined) {
                      existing.chunks.push(delta);
                      existing.dirty = true;
                    } else {
                      buffered.set(key, {
                        turnId,
                        itemId,
                        baseText: "",
                        chunks: [delta],
                        dirty: true,
                      });
                    }
                    return yield* Ref.modify(flushScheduled, (scheduled) => [!scheduled, true]);
                  }),
                );
                if (shouldSchedule) {
                  yield* Effect.sleep(Duration.millis(Math.max(1, input.flushIntervalMs))).pipe(
                    Effect.andThen(flushDirty),
                    Effect.interruptible,
                    Effect.forkIn(coalescerScope),
                  );
                }
              }),
            ),
      complete: ({ turnId, itemId, finalText, emitEmpty = true }) =>
        flushLock.withPermit(
          Effect.gen(function* () {
            const key = providerTextBufferKey(turnId, itemId);
            const existing = buffered.get(key);
            const text =
              finalText !== undefined
                ? finalText
                : existing !== undefined
                  ? materializeBufferedText(existing)
                  : "";
            if (emitEmpty || text.length > 0) {
              yield* input.emit({ turnId, itemId, text, completed: true });
            }
            buffered.delete(key);
            return text;
          }),
        ),
      flushTurn: (turnId, discardItem) =>
        drain({
          predicate: (message) => message.turnId === turnId,
          completed: true,
          onlyDirty: false,
          ...(discardItem ? { discardItem } : {}),
        }),
    };
  },
);
