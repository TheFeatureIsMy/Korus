import { describe, expect, it } from "vite-plus/test";
import {
  autoSettleDaysField,
  type AutoSettleDaysField,
  commitAutoSettleDaysField,
  editAutoSettleDaysField,
  pickDeviceLocalSettingsPatch,
  syncAutoSettleDaysField,
} from "./SettingsPanels.logic";

describe("auto-settle days field", () => {
  const type = (field: AutoSettleDaysField, ...drafts: string[]) =>
    drafts.reduce(editAutoSettleDaysField, field);

  it("saves only the finished edit, never a value typed on the way", () => {
    const typed = type(autoSettleDaysField(14), "1", "", "3", "30");
    expect(typed.pending).toBeNull();

    const committed = commitAutoSettleDaysField(typed);
    expect(committed.submit).toBe(30);
    expect(commitAutoSettleDaysField(committed.field).submit).toBeNull();

    const confirmed = syncAutoSettleDaysField(committed.field, 30);
    expect(confirmed).toMatchObject({ saved: 30, draft: "30", pending: null });
  });

  it.each(["0", "91"])("restores the saved value for %j", (draft) => {
    const committed = commitAutoSettleDaysField(type(autoSettleDaysField(14), draft));
    expect(committed.submit).toBeNull();
    expect(committed.field.draft).toBe("14");
  });
});

describe("pickDeviceLocalSettingsPatch", () => {
  it("keeps only client-local keys and drops server and shared keys", () => {
    const patch = pickDeviceLocalSettingsPatch({
      chatWidth: "compact",
      fontFamilySans: "monospace",
      defaultThreadEnvMode: "worktree",
      sidebarAutoSettleAfterDays: 30,
      responseStreamingMode: "smooth",
      enableAgentBrowserAccess: true,
      favorites: [],
      unknownSetting: 1,
    });
    expect(patch).toEqual({ chatWidth: "compact", fontFamilySans: "monospace" });
  });
});
