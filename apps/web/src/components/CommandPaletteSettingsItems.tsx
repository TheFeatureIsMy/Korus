import { useLocation, useNavigate } from "@tanstack/react-router";
import { mFallback, useGT, useMessages } from "gt-react";
import { SettingsIcon } from "lucide-react";

import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "./CommandPalette.logic";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { useOptionalSettingsScope } from "./settings/SettingsScopeContext";
import { resolveSettingsScope, type SettingsScopeSearch } from "./settings/settingsScope";
import {
  getSettingsItemRequiredScope,
  settingsForThisPlatform,
  settingsSearchTargetScopeSearch,
  revealSettingsSearchTarget,
  SETTINGS_NAV_LABELS,
  SETTINGS_SECTION_LABELS,
  sectionForPath,
} from "./settings/settingsSearch";
import { useSettingsProjectGroups } from "./settings/useSettingsProjectGroups";
import { useAvailableSettingsSearchItems } from "./settings/useAvailableSettingsSearchItems";

const NO_SETTINGS_ITEMS: ReadonlyArray<CommandPaletteActionItem> = [];

export function useCommandPaletteSettingsItems(
  searching: boolean,
): ReadonlyArray<CommandPaletteActionItem> {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const locationSearch = useLocation({
    select: (location): SettingsScopeSearch => ({
      project: typeof location.search.project === "string" ? location.search.project : undefined,
      machine: typeof location.search.machine === "string" ? location.search.machine : undefined,
      checkout: typeof location.search.checkout === "string" ? location.search.checkout : undefined,
    }),
  });
  const scopeContext = useOptionalSettingsScope();
  const groups = useSettingsProjectGroups();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const availableSettingsSearchItems = useAvailableSettingsSearchItems();
  if (!searching) return NO_SETTINGS_ITEMS;
  const scopeSearch = scopeContext?.search ?? locationSearch;
  const currentScopeKind =
    scopeContext?.scope.kind ??
    resolveSettingsScope(scopeSearch, groups, environments, messages).kind;
  const environmentIds = environments.map((environment) => environment.environmentId);
  const sectionLabels = new Map<string, string>();
  return settingsForThisPlatform(availableSettingsSearchItems).map((item) => ({
    kind: "action",
    value: `setting:${item.id}`,
    // Matches the English and the displayed language, like the settings search.
    searchTerms: [
      item.title,
      SETTINGS_SECTION_LABELS[item.to],
      SETTINGS_NAV_LABELS[item.to],
      ...(item.searchTerms ?? []),
    ].flatMap((term) => [messages(term), mFallback(term)]),
    title: messages(item.title),
    description: (() => {
      const section = sectionForPath(item.to);
      if (!section) return gt`Settings`;
      let label = sectionLabels.get(section.canonicalPath);
      if (!label) {
        label = messages(section.label);
        sectionLabels.set(section.canonicalPath, label);
      }
      return label;
    })(),
    ...(item.secondary ? { secondary: true } : {}),
    icon: <SettingsIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      const targetId = item.targetId ?? item.id;
      revealSettingsSearchTarget(targetId);
      const nextScopeSearch = settingsSearchTargetScopeSearch({
        requiredScope: getSettingsItemRequiredScope(item),
        currentScopeKind,
        search: scopeSearch,
        groups,
        currentEnvironmentId: scopeContext?.environment?.environmentId ?? null,
        environmentIds,
        primaryEnvironmentId,
      });
      await navigate({
        to: item.to,
        ...(nextScopeSearch
          ? {
              search: {
                project: nextScopeSearch.project,
                machine: nextScopeSearch.machine,
                checkout: nextScopeSearch.checkout,
              },
            }
          : {}),
        hash: targetId,
        replace: pathname === item.to,
        hashScrollIntoView: false,
        state: { settingsTargetHighlight: true },
      });
    },
  }));
}
