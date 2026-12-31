import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import {
  useIssuesSupported,
  usePrimaryEnvironmentId,
  usePullRequestsSupported,
} from "../../state/environments";
import { SidebarProvider } from "../ui/sidebar";
import { SidebarUtilityRail } from "./SidebarChrome";

vi.mock("../../state/environments", { spy: true });
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({ data: null })) as never,
}));

describe("SidebarUtilityRail More menu", () => {
  it("opens archived threads from the dropdown", async () => {
    vi.mocked(usePrimaryEnvironmentId).mockReturnValue(null);
    vi.mocked(usePullRequestsSupported).mockReturnValue(false);
    vi.mocked(useIssuesSupported).mockReturnValue(false);
    await using screen = await render(
      <SidebarProvider>
        <SidebarUtilityRail />
      </SidebarProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: "More", exact: true }));
    await userEvent.click(
      await screen.getByRole("menuitem", { name: "Archived threads" }).element(),
    );

    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe("/settings/archived"),
    );
  });
});
