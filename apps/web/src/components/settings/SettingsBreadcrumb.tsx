import { Link } from "@tanstack/react-router";
import { msg, useGT, useMessages } from "gt-react";

import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
} from "../WorkspaceBreadcrumb";
import { sectionForPath, SETTINGS_SECTION_LABELS } from "./settingsSearch";
import { useOptionalSettingsScope } from "./SettingsScopeContext";

const SETTINGS_BREADCRUMB_LABELS: Readonly<Record<string, string>> = {
  ...SETTINGS_SECTION_LABELS,
  "/settings/open-source-licenses": msg("Open source licenses"),
};

export function SettingsBreadcrumb({ pathname }: { pathname: string }) {
  const gt = useGT();
  const m = useMessages();
  const scopeContext = useOptionalSettingsScope();
  const normalizedPathname = pathname.replace(/\/+$/, "") || "/";
  const section = sectionForPath(normalizedPathname);
  const sectionLabel = section ? m(section.label) : null;
  const pageLabel = m(SETTINGS_BREADCRUMB_LABELS[normalizedPathname] ?? section?.label ?? "");
  const resolvedSectionLabel = sectionLabel ?? pageLabel;
  const showPageLabel = pageLabel !== "" && pageLabel !== resolvedSectionLabel;

  return (
    <WorkspaceBreadcrumb ariaLabel={gt`Settings breadcrumb`}>
      {section && showPageLabel ? (
        <>
          <WorkspaceBreadcrumbItem>
            <Link
              to={section.canonicalPath}
              search={scopeContext?.search ?? {}}
              className="truncate hover:text-foreground"
            >
              {resolvedSectionLabel}
            </Link>
          </WorkspaceBreadcrumbItem>
          <WorkspaceBreadcrumbSeparator />
        </>
      ) : null}
      <WorkspaceBreadcrumbItem current className="truncate">
        {showPageLabel ? pageLabel : resolvedSectionLabel}
      </WorkspaceBreadcrumbItem>
    </WorkspaceBreadcrumb>
  );
}
