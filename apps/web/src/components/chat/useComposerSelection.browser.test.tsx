import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ServerProvider,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { createModelSelection } from "@t3tools/shared/model";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const mocks = vi.hoisted(() => ({
  setModelSelection: null as ((value: unknown) => Promise<AtomCommandResult<void, unknown>>) | null,
}));

vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() => (value: unknown) => mocks.setModelSelection?.(value)) as never,
}));

vi.mock(import("../../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentThreadShells: {
      ...actual.environmentThreadShells,
      threadShellAtom: ((ref: { threadId: string }) => shellAtom(ref.threadId)) as never,
    },
  };
});

import { render } from "../../../test/render";
import { queuedRunEditDraftId, useComposerDraftStore } from "../../composerDraftStore";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { useComposerSelection } from "./useComposerSelection";

// Kept alive so a shell set before the hook mounts is still there when it saves a pick.
const shellAtom = Atom.family((_threadId: string) => Atom.make<unknown>(null).pipe(Atom.keepAlive));

function setup() {
  const setModelSelection = vi.fn<(value: unknown) => Promise<AtomCommandResult<void, unknown>>>();
  mocks.setModelSelection = setModelSelection;
  return { setModelSelection };
}

const environmentId = EnvironmentId.make("environment-local");
const cursor = ProviderInstanceId.make("cursor");
const stored = createModelSelection(cursor, "claude-opus-5-5", [{ id: "effort", value: "medium" }]);

const providers: ReadonlyArray<ServerProvider> = [
  {
    instanceId: cursor,
    driver: ProviderDriverKind.make("cursor"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [{ slug: "auto-smart", name: "Auto", isCustom: false, capabilities: {} }],
    slashCommands: [],
    skills: [],
  },
];

// The hook reads only the thread's identity and stored selection.
function cursorThread(id: string) {
  return { environmentId, id: ThreadId.make(id), modelSelection: stored } as EnvironmentThreadShell;
}

function ExhaustedButton(props: {
  target: { instanceId: ProviderInstanceId; model: string };
  disabledReason: string | null;
  onSelect: (instanceId: ProviderInstanceId, model: string) => void;
}) {
  return (
    <button
      type="button"
      disabled={props.disabledReason !== null}
      onClick={() => props.onSelect(props.target.instanceId, props.target.model)}
    >
      Pick exhausted target
    </button>
  );
}

function Picker(props: {
  thread: EnvironmentThreadShell;
  runtime: Parameters<typeof useComposerSelection>[0]["activeRuntime"];
  model?: string;
  draftTarget?: Parameters<typeof useComposerSelection>[0]["composerDraftTarget"];
  providers?: ReadonlyArray<ServerProvider>;
  target?: { instanceId: ProviderInstanceId; model: string };
  exhaustedTarget?: { instanceId: ProviderInstanceId; model: string };
  lockedProvider?: ProviderDriverKind | null;
  supportsProviderSwitchingViaHandoff?: boolean;
  quotaFrozen?: boolean;
}) {
  const { getModelDisabledReason, handleRuntimeModeChangeStable, onProviderModelSelectStable } =
    useComposerSelection({
      environmentId,
      composerDraftTarget: props.draftTarget ?? scopeThreadRef(environmentId, props.thread.id),
      draftThread: null,
      activeThread: props.thread,
      activeRuntime: props.runtime,
      activeProjectSettings: { settings: { newWorktreesStartFromOrigin: false } },
      settings: DEFAULT_UNIFIED_SETTINGS,
      providerStatuses: props.providers ?? providers,
      lockedProvider: props.lockedProvider ?? null,
      supportsProviderSwitchingViaHandoff: props.supportsProviderSwitchingViaHandoff ?? true,
      quotaFrozen: props.quotaFrozen ?? false,
      multipleModelSelections: null,
      runtimeMode: "full-access",
      isLocalDraftThread: false,
      canOverrideServerThreadEnvMode: false,
      setPendingServerThreadEnvModeEntry: () => {},
      setPendingServerThreadStartFromOriginByThreadId: () => {},
      scheduleComposerFocus: () => {},
    });
  const targetInstanceId = props.target?.instanceId ?? cursor;
  const targetModel = props.target?.model ?? props.model ?? stored.model;
  return (
    <>
      <button
        type="button"
        onClick={() => onProviderModelSelectStable(targetInstanceId, targetModel)}
      >
        Pick the model
      </button>
      {props.exhaustedTarget ? (
        <ExhaustedButton
          target={props.exhaustedTarget}
          disabledReason={getModelDisabledReason(
            props.exhaustedTarget.instanceId,
            props.exhaustedTarget.model,
          )}
          onSelect={onProviderModelSelectStable}
        />
      ) : null}
      {props.quotaFrozen ? (
        <button type="button" onClick={() => handleRuntimeModeChangeStable("auto")}>
          Change runtime mode
        </button>
      ) : null}
    </>
  );
}

it("saves a re-picked model again when its first save failed", async () => {
  const { setModelSelection } = setup();
  setModelSelection
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("offline"))))
    .mockResolvedValue(AsyncResult.success(undefined));
  const thread = cursorThread("thread-cursor-retry");
  appAtomRegistry.set(shellAtom(thread.id), thread);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <Picker thread={thread} runtime={null} model="auto-smart" />
    </AppAtomRegistryProvider>,
  );
  const pick = page.getByRole("button", { name: "Pick the model" });
  await pick.click();
  await vi.waitFor(() => expect(setModelSelection).toHaveBeenCalledTimes(1));
  await pick.click();

  const autoSave = expect.objectContaining({
    input: {
      threadId: thread.id,
      modelSelection: expect.objectContaining({ instanceId: cursor, model: "auto-smart" }),
    },
  });
  await vi.waitFor(() => expect(setModelSelection.mock.calls).toEqual([[autoSave], [autoSave]]));
});

it("keeps a queued edit's model pick in its own draft", async () => {
  const { setModelSelection } = setup();
  const thread = cursorThread("thread-queued-edit");
  const threadRef = scopeThreadRef(environmentId, thread.id);
  const draftTarget = queuedRunEditDraftId(threadRef, RunId.make("queued-run"));
  await using _screen = await render(
    <Picker thread={thread} runtime={null} model="auto-smart" draftTarget={draftTarget} />,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();
  const store = useComposerDraftStore.getState();
  expect(store.getComposerDraft(draftTarget)?.modelSelectionByProvider[cursor]?.model).toBe(
    "auto-smart",
  );
  expect(store.getComposerDraft(threadRef)).toBeNull();
  expect(setModelSelection).not.toHaveBeenCalled();
});

it("switches a quota-frozen started thread to another CLI while refusing exhausted targets and mode edits", async () => {
  const { setModelSelection } = setup();
  setModelSelection.mockResolvedValue(AsyncResult.success(undefined));
  const codex = ProviderInstanceId.make("codex-quota-frozen");
  const claude = ProviderInstanceId.make("claude-quota-frozen");
  const quotaProviders: ReadonlyArray<ServerProvider> = [
    {
      ...providers[0]!,
      instanceId: codex,
      driver: ProviderDriverKind.make("codex"),
      models: [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: {} }],
      usageLimits: {
        checkedAt: "2026-01-01T00:00:00.000Z",
        windows: [
          {
            id: "primary",
            kind: "session",
            label: "Session",
            usedPercent: 100,
            resetsAt: "2099-01-01T00:00:00.000Z",
          },
        ],
      },
    },
    {
      ...providers[0]!,
      instanceId: claude,
      driver: ProviderDriverKind.make("claudeAgent"),
      models: [{ slug: "claude-sonnet-4-5", name: "Sonnet", isCustom: false, capabilities: {} }],
    },
  ];
  const thread = {
    environmentId,
    id: ThreadId.make("thread-quota-frozen"),
    modelSelection: createModelSelection(codex, "gpt-5.4"),
  } as EnvironmentThreadShell;
  const threadRef = scopeThreadRef(environmentId, thread.id);
  const runtime = {
    providerInstanceId: codex,
  } as Parameters<typeof useComposerSelection>[0]["activeRuntime"];
  appAtomRegistry.set(shellAtom(thread.id), thread);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <Picker
        thread={thread}
        runtime={runtime}
        providers={quotaProviders}
        target={{ instanceId: claude, model: "claude-sonnet-4-5" }}
        exhaustedTarget={{ instanceId: codex, model: "gpt-5.4" }}
        lockedProvider={ProviderDriverKind.make("codex")}
        supportsProviderSwitchingViaHandoff={false}
        quotaFrozen
      />
    </AppAtomRegistryProvider>,
  );

  await expect.element(page.getByRole("button", { name: "Pick exhausted target" })).toBeDisabled();
  await page.getByRole("button", { name: "Change runtime mode" }).click();
  expect(
    useComposerDraftStore.getState().getComposerDraft(threadRef)?.runtimeMode ?? null,
  ).toBeNull();

  await page.getByRole("button", { name: "Pick the model" }).click();
  await vi.waitFor(() => expect(setModelSelection).toHaveBeenCalledTimes(1));
  expect(setModelSelection.mock.calls[0]?.[0]).toMatchObject({
    input: {
      threadId: thread.id,
      modelSelection: { instanceId: claude, model: "claude-sonnet-4-5" },
    },
  });
});
