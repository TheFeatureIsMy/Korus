import "~/index.css";

import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { act, fakeTimers, render } from "../../../test/render";

const mocks = vi.hoisted(() => ({
  updateSettings: vi.fn(),
}));

vi.mock("~/hooks/useSettings", () => ({
  useUpdateEnvironmentSettings: () => mocks.updateSettings,
  useEnvironmentIdentificationMode: () => "none",
  useClientSettings: () => false,
}));

import { CollapsedComposerStopAction, ComposerPrimaryActions } from "./ComposerPrimaryActions";

function setup() {
  mocks.updateSettings.mockReset();
  return {
    compact: true,
    canOperateThread: true,
    pendingAction: null,
    isRunning: true,
    canInterrupt: true,
    canResume: false,
    isSendBusy: false,
    sendDisabledReason: null,
    isEnvironmentUnavailable: false,
    isPreparingWorktree: false,
    hasSendableContent: false,
    onPreviousPendingQuestion: vi.fn(),
    onInterrupt: vi.fn(),
    onResume: vi.fn(),
    onSubmitMessage: vi.fn(),
  } satisfies ComponentProps<typeof ComposerPrimaryActions>;
}

it.each(["resume", "draft", "question"] as const)(
  "disables duplicate Stop clicks and lets the next action run immediately once stopped (%s)",
  async (mode) => {
    const props = setup();
    const submit = vi.fn();
    const pendingAction =
      mode === "question"
        ? {
            questionIndex: 0,
            isLastQuestion: true,
            canAdvance: true,
            isResponding: false,
            isComplete: true,
          }
        : null;
    const view = (overrides: Partial<ComponentProps<typeof ComposerPrimaryActions>> = {}) => (
      <form
        style={{ display: "flex", justifyContent: "flex-end", width: "400px" }}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <ComposerPrimaryActions {...props} pendingAction={pendingAction} {...overrides} />
      </form>
    );
    await using screen = await render(view());
    using _timers = fakeTimers();
    await act(() =>
      (
        screen.getByRole("button", { name: "Stop generation" }).element() as HTMLButtonElement
      ).click(),
    );
    expect(screen.getByRole("button", { name: "Stopping", exact: true }).element()).toBeDisabled();
    await act(() =>
      (
        screen.getByRole("button", { name: "Stopping", exact: true }).element() as HTMLButtonElement
      ).click(),
    );
    expect(props.onInterrupt).toHaveBeenCalledTimes(1);

    await screen.rerender(
      view({
        isRunning: false,
        canInterrupt: false,
        canResume: true,
        hasSendableContent: mode === "draft",
      }),
    );
    const action = { resume: "Resume thread", draft: "Submit message", question: "Submit" }[mode];
    expect(screen.getByRole("button", { name: "Stop generation" }).query()).toBeNull();
    const target = screen
      .getByRole("button", { name: action, exact: true })
      .element() as HTMLButtonElement;
    const expected = { resume: props.onResume, draft: props.onSubmitMessage, question: submit }[
      mode
    ];
    await act(() => target.click());
    expect(expected).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTime(499));
    await act(() => target.click());
    expect(expected).toHaveBeenCalledTimes(2);

    await screen.rerender(view());
    expect(screen.getByRole("button", { name: "Stop generation" }).element()).toBeEnabled();
  },
);

it("keeps Stop immediately left of Send while running and keeps Send right edge stable", async () => {
  const props = setup();
  const view = (hasSendableContent: boolean) => (
    <div style={{ display: "flex", justifyContent: "flex-end", width: "400px" }}>
      <ComposerPrimaryActions {...props} hasSendableContent={hasSendableContent} />
    </div>
  );
  await using screen = await render(view(false));
  const stop = screen.getByRole("button", { name: "Stop generation" }).element() as HTMLElement;
  const send = screen.getByRole("button", { name: "Steer message" }).element() as HTMLElement;
  expect(send).toBeDisabled();
  const emptyStopRect = stop.getBoundingClientRect();
  const emptySendRect = send.getBoundingClientRect();
  expect(emptyStopRect.right).toBeLessThanOrEqual(emptySendRect.left + 0.5);
  expect(stop.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  expect(stop.nextElementSibling?.contains(send)).toBe(true);

  await screen.rerender(view(true));
  const nextStop = screen.getByRole("button", { name: "Stop generation" }).element() as HTMLElement;
  const nextSend = screen.getByRole("button", { name: "Steer message" }).element() as HTMLElement;
  expect(nextSend).toBeEnabled();
  expect(nextStop.getBoundingClientRect().right).toBeLessThanOrEqual(
    nextSend.getBoundingClientRect().left + 0.5,
  );
  expect(nextSend.getBoundingClientRect().right).toBeCloseTo(emptySendRect.right, 1);

  await screen.rerender(<ComposerPrimaryActions {...props} isRunning={false} hasSendableContent />);
  expect(screen.getByRole("button", { name: "Stop generation" }).query()).toBeNull();
  expect(screen.getByRole("button", { name: "Submit message" }).element()).toBeEnabled();
});

it("allows retry after ten seconds and does not block a late Resume click", async () => {
  const props = setup();
  await using screen = await render(<ComposerPrimaryActions {...props} />);
  using _timers = fakeTimers();
  await act(() =>
    (
      screen.getByRole("button", { name: "Stop generation" }).element() as HTMLButtonElement
    ).click(),
  );
  await act(() => vi.advanceTimersByTime(9_999));
  expect(screen.getByRole("button", { name: "Stopping", exact: true }).element()).toBeDisabled();
  await act(() => vi.advanceTimersByTime(1));
  await act(() =>
    (
      screen.getByRole("button", { name: "Stop generation" }).element() as HTMLButtonElement
    ).click(),
  );
  await screen.rerender(
    <ComposerPrimaryActions {...props} isRunning={false} canInterrupt={false} canResume />,
  );
  await act(() =>
    (screen.getByRole("button", { name: "Resume thread" }).element() as HTMLButtonElement).click(),
  );
  expect(props.onInterrupt).toHaveBeenCalledTimes(2);
  expect(props.onResume).toHaveBeenCalledTimes(1);
});

it("keeps a pending stop when the run id clears and resets it for a different run", async () => {
  const props = setup();
  await using screen = await render(<ComposerPrimaryActions {...props} runId="first" />);
  await act(() =>
    (
      screen.getByRole("button", { name: "Stop generation" }).element() as HTMLButtonElement
    ).click(),
  );
  await screen.rerender(<ComposerPrimaryActions {...props} runId={null} />);
  expect(screen.getByRole("button", { name: "Stopping", exact: true }).element()).toBeDisabled();
  await screen.rerender(<ComposerPrimaryActions {...props} runId="second" />);
  expect(screen.getByRole("button", { name: "Stop generation" }).element()).toBeEnabled();
});

it("swaps the collapsed composer's send button for Stop while a turn can be stopped", async () => {
  const onInterrupt = vi.fn();
  const collapsed = (overrides: { canInterrupt?: boolean; hasSendableContent?: boolean } = {}) => (
    <CollapsedComposerStopAction
      canOperateThread
      canInterrupt={overrides.canInterrupt ?? true}
      runId="run"
      hasSendableContent={overrides.hasSendableContent ?? false}
      isEditingQueuedMessage={false}
      onInterrupt={onInterrupt}
    >
      <button type="button">Send message</button>
    </CollapsedComposerStopAction>
  );
  await using screen = await render(collapsed({ hasSendableContent: true }));
  await expect.element(screen.getByRole("button", { name: "Send message" })).toBeVisible();
  await screen.rerender(collapsed());
  await act(() =>
    (
      screen.getByRole("button", { name: "Stop generation" }).element() as HTMLButtonElement
    ).click(),
  );
  expect(onInterrupt).toHaveBeenCalledTimes(1);
  await expect
    .element(screen.getByRole("button", { name: "Stopping", exact: true }))
    .toBeDisabled();
  await screen.rerender(collapsed({ canInterrupt: false }));
  await expect.element(screen.getByRole("button", { name: "Send message" })).toBeVisible();
});

it("renders a two-segment Queue and Steer switch while running and saves changes", async () => {
  const props = setup();
  const onToggleKeepFullHistory = vi.fn();
  await using screen = await render(
    <ComposerPrimaryActions
      {...props}
      followUpBehavior="queue"
      compactBeforeSendTokens={120_000}
      keepFullHistory={false}
      onToggleKeepFullHistory={onToggleKeepFullHistory}
    />,
  );
  const group = screen.getByRole("group", { name: "Follow-up behavior" });
  await expect.element(group).toBeVisible();
  const queue = screen.getByRole("button", { name: "Queue", exact: true });
  const steer = screen.getByRole("button", { name: "Steer", exact: true });
  expect(queue.element().getAttribute("aria-pressed")).toBe("true");
  expect(steer.element().getAttribute("aria-pressed")).toBe("false");

  await steer.click();
  expect(mocks.updateSettings).toHaveBeenCalledTimes(1);
  expect(mocks.updateSettings).toHaveBeenCalledWith({ followUpBehavior: "steer" });

  await screen.rerender(
    <ComposerPrimaryActions
      {...props}
      followUpBehavior="steer"
      compactBeforeSendTokens={120_000}
      keepFullHistory={false}
      onToggleKeepFullHistory={onToggleKeepFullHistory}
    />,
  );
  expect(
    screen
      .getByRole("button", { name: "Steer", exact: true })
      .element()
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(screen.container.querySelector("[data-chat-composer-compact-send]")).toBeNull();
  expect(onToggleKeepFullHistory).not.toHaveBeenCalled();
});

it("hides the Queue and Steer switch for pending questions, quota freeze, or idle turns", async () => {
  const props = setup();
  const pendingAction = {
    questionIndex: 0,
    isLastQuestion: true,
    canAdvance: true,
    isResponding: false,
    isComplete: true,
  };
  await using screen = await render(
    <ComposerPrimaryActions {...props} pendingAction={pendingAction} followUpBehavior="queue" />,
  );
  expect(screen.getByRole("group", { name: "Follow-up behavior" }).query()).toBeNull();
  expect(screen.getByRole("button", { name: "Stop generation" }).element()).toBeVisible();
  expect(screen.getByRole("button", { name: "Submit", exact: true }).element()).toBeEnabled();

  await screen.rerender(<ComposerPrimaryActions {...props} quotaFrozen followUpBehavior="queue" />);
  expect(screen.getByRole("group", { name: "Follow-up behavior" }).query()).toBeNull();
  expect(screen.getByRole("button", { name: "Stop generation" }).element()).toBeVisible();

  await screen.rerender(<ComposerPrimaryActions {...props} isRunning={false} />);
  expect(screen.getByRole("group", { name: "Follow-up behavior" }).query()).toBeNull();
});
