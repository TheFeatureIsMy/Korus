import { Link } from "@tanstack/react-router";
import { FileDiffIcon, GitBranchIcon } from "lucide-react";
import { useGT, useMessages } from "gt-react";

import { Button } from "../ui/button";
import { SETTINGS_SECTION_LABELS, type SettingsPath } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";

const CODE_SETTINGS_PATHS = new Set<string>(["/settings/source-control", "/settings/diffs"]);

const CODE_SETTINGS_TABS: ReadonlyArray<{
  readonly to: Extract<SettingsPath, "/settings/source-control" | "/settings/diffs">;
  readonly icon: typeof GitBranchIcon;
}> = [
  { to: "/settings/source-control", icon: GitBranchIcon },
  { to: "/settings/diffs", icon: FileDiffIcon },
];

export function isCodeSettingsPathname(pathname: string): boolean {
  return CODE_SETTINGS_PATHS.has(pathname.replace(/\/+$/, "") || "/");
}

export function CodeSettingsTabs({ pathname }: { readonly pathname: string }) {
  const gt = useGT();
  const m = useMessages();
  const { search } = useSettingsScope();
  const normalizedPathname = pathname.replace(/\/+$/, "") || "/";

  return (
    <nav
      aria-label={gt`Source control and diff settings`}
      className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border/70 px-5 py-2"
    >
      {CODE_SETTINGS_TABS.map(({ to, icon: Icon }) => {
        const active = normalizedPathname === to;
        return (
          <Button
            key={to}
            size="sm"
            variant={active ? "secondary" : "ghost"}
            render={<Link to={to} search={search} aria-current={active ? "page" : undefined} />}
          >
            <Icon aria-hidden />
            <span>{m(SETTINGS_SECTION_LABELS[to])}</span>
          </Button>
        );
      })}
    </nav>
  );
}
