import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

const persisted = vi.hoisted(() => ({ title: "" }));
const openMenu = vi.hoisted(() => vi.fn());
const closeMenu = vi.hoisted(() => vi.fn());
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() =>
    async ({ input }: { input: { title: string } }) => {
      persisted.title = input.title;
      return { _tag: "Success" };
    }) as never,
}));
vi.mock(import("~/hooks/useThreadActionMenu"), () => ({
  useThreadActionMenu: () => ({ openMenu, closeMenu, readMenu: () => null }),
}));
vi.mock(import("../ProjectFavicon"), () => ({ ProjectFavicon: () => <span /> }));

import { render } from "../../../test/render";
import { ChatHeader } from "./ChatHeader";

function header(title: string, overrides: Partial<React.ComponentProps<typeof ChatHeader>> = {}) {
  return (
    <>
      <ChatHeader
        activeThreadEnvironmentId={EnvironmentId.make("environment")}
        activeThreadId={ThreadId.make("thread")}
        activeThreadTitle={title}
        isServerThread
        activeProject={null}
        parentThreadLink={null}
        onOpenThread={() => {}}
        rightPanelOpen={false}
        onNewThreadInProject={() => {}}
        {...overrides}
      />
      <div tabIndex={0}>Outside rename</div>
      <button type="button">Outside button</button>
    </>
  );
}

it.each(["blur", "Enter"] as const)(
  "preserves a concurrent title update when an untouched rename ends with %s",
  async (finish) => {
    persisted.title = "New thread";
    await using screen = await render(header(persisted.title));
    await screen.getByRole("button", { name: "Rename thread" }).click();
    const input = screen.getByRole("textbox", { name: "Thread title" });
    await expect.element(input).toHaveValue("New thread");

    persisted.title = "Fix login redirect";
    await screen.rerender(header(persisted.title));
    openMenu.mockClear();
    const outside = screen.getByText("Outside rename");
    if (finish === "Enter") await userEvent.keyboard("{Enter}");
    else await outside.click();

    await expect.element(input).not.toBeInTheDocument();
    await expect
      .element(finish === "Enter" ? screen.getByRole("button", { name: "Rename thread" }) : outside)
      .toHaveFocus();
    expect(openMenu).not.toHaveBeenCalled();
    expect(persisted.title).toBe("Fix login redirect");

    await screen.rerender(header(persisted.title));
    await screen.getByRole("button", { name: "Rename thread" }).click();
    await screen.getByRole("textbox", { name: "Thread title" }).fill("My edited title");
    persisted.title = "Another concurrent title";
    await screen.rerender(header(persisted.title));
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("textbox", { name: "Thread title" }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Rename thread" })).toHaveFocus();
    expect(persisted.title).toBe("My edited title");
  },
);

it("cancels rename on Escape without saving", async () => {
  persisted.title = "Original title";
  await using screen = await render(header(persisted.title));

  await screen.getByRole("button", { name: "Rename thread" }).click();
  const input = screen.getByRole("textbox", { name: "Thread title" });
  await input.fill("Discarded title");
  await userEvent.keyboard("{Escape}");

  await expect
    .element(screen.getByRole("textbox", { name: "Thread title" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Rename thread" })).toHaveFocus();
  expect(persisted.title).toBe("Original title");
});

it("commits a typed rename on blur even when focus moves to another button", async () => {
  persisted.title = "Original title";
  await using screen = await render(header(persisted.title));

  await screen.getByRole("button", { name: "Rename thread" }).click();
  await screen.getByRole("textbox", { name: "Thread title" }).fill("Renamed from blur");
  await screen.getByRole("button", { name: "Outside button" }).click();

  await expect
    .element(screen.getByRole("textbox", { name: "Thread title" }))
    .not.toBeInTheDocument();
  await vi.waitFor(() => expect(persisted.title).toBe("Renamed from blur"));
});

it("commits a rename when a button outside the input receives blur via relatedTarget", async () => {
  persisted.title = "Original title";
  await using screen = await render(header(persisted.title));

  await screen.getByRole("button", { name: "Rename thread" }).click();
  const input = screen.getByRole("textbox", { name: "Thread title" });
  const inputEl = input.element() as HTMLInputElement;
  await input.fill("Targeted blur title");
  const menuButton = screen.getByRole("button", { name: "Outside button" }).element();
  inputEl.dispatchEvent(new FocusEvent("blur", { bubbles: true, relatedTarget: menuButton }));
  inputEl.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: menuButton }));

  await expect
    .element(screen.getByRole("textbox", { name: "Thread title" }))
    .not.toBeInTheDocument();
  expect(persisted.title).toBe("Targeted blur title");
});

it("separates title rename from the thread actions menu button", async () => {
  openMenu.mockClear();
  persisted.title = "Menu title";
  await using screen = await render(header("Menu title"));

  const actions = screen.getByRole("button", { name: "Thread actions for Menu title" });
  await actions.click();
  expect(openMenu).toHaveBeenCalledTimes(1);
  await expect
    .element(screen.getByRole("textbox", { name: "Thread title" }))
    .not.toBeInTheDocument();

  await screen.getByRole("button", { name: "Rename thread" }).click();
  await expect.element(screen.getByRole("textbox", { name: "Thread title" })).toBeInTheDocument();
  expect(openMenu).toHaveBeenCalledTimes(1);
});

it("opens the project from the project name and keeps new thread in project separate", async () => {
  const onNewThreadInProject = vi.fn();
  const activeProject = {
    id: "project-1",
    title: "Korus",
    workspaceRoot: "/repo/korus",
    environmentId: EnvironmentId.make("environment"),
    faviconPath: null,
    projectIcon: null,
    repositoryIdentity: null,
  } as unknown as EnvironmentProject;
  await using screen = await render(header("Menu title", { activeProject, onNewThreadInProject }));
  const navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined as never);

  await screen.getByRole("button", { name: "New thread in Korus" }).click();
  expect(onNewThreadInProject).toHaveBeenCalledTimes(1);
  expect(navigate).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: "Open project Korus" }).click();
  expect(navigate).toHaveBeenCalledTimes(1);
  expect(navigate.mock.calls[0]?.[0]).toMatchObject({
    to: "/projects/$projectKey",
    params: { projectKey: expect.any(String) },
  });
  expect(onNewThreadInProject).toHaveBeenCalledTimes(1);
});
