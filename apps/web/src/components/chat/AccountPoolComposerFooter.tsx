import { isProviderAvailable, type EnvironmentId, type ProviderDriverKind } from "@t3tools/contracts";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { PlusIcon, ShieldCheckIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { useEnvironmentProviders } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";

interface AccountPoolComposerFooterProps {
  readonly environmentId: EnvironmentId;
  readonly activeDriverKind: ProviderDriverKind | undefined;
  readonly onRequestClose: () => void;
}

export function AccountPoolComposerFooter({
  environmentId,
  activeDriverKind,
  onRequestClose,
}: AccountPoolComposerFooterProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const providersByEnvironment = useEnvironmentProviders();
  const providers = providersByEnvironment.get(environmentId) ?? EMPTY_SERVER_PROVIDERS;

  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps quota expiration checks live via a 30s clock timer while mounted
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  if (!activeDriverKind || activeDriverKind === "replay") {
    return null;
  }
  const sameEngineAccounts = providers.filter(
    (provider) =>
      provider.driver === activeDriverKind &&
      provider.installed &&
      provider.auth.status !== "unauthenticated",
  );
  const availableSameEngine = sameEngineAccounts.filter(
    (provider) =>
      provider.enabled &&
      isProviderAvailable(provider) &&
      exhaustedUsageWindow(provider, now) === undefined,
  );
  const fallbackSelection = settings.fallbackModelSelection;
  const fallbackProvider = fallbackSelection
    ? providers.find((provider) => provider.instanceId === fallbackSelection.instanceId)
    : undefined;

  const autoFailover = settings.autoFailoverLimitedThreads;

  return (
    <div className="flex items-center justify-between gap-2 border-t border-border/60 bg-muted/20 px-2.5 py-1.5 text-2xs">
      <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
        <ShieldCheckIcon
          className={cn(
            "size-3.5 shrink-0",
            autoFailover ? "text-success" : "text-muted-foreground/60",
          )}
          aria-hidden
        />
        <span className="truncate">
          {sameEngineAccounts.length >= 2 ? (
            <T>
              Pool: <Var>{availableSameEngine.length}</Var>/<Var>{sameEngineAccounts.length}</Var>{" "}
              ready
            </T>
          ) : fallbackProvider ? (
            <T>
              Fallback: <Var>{fallbackProvider.displayName}</Var>
            </T>
          ) : (
            <T>Account pool</T>
          )}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          className={cn(
            "rounded-md border px-1.5 py-0.5 text-2xs font-medium transition-colors",
            autoFailover
              ? "border-success/35 bg-success/10 text-success hover:bg-success/15"
              : "border-border/70 bg-background/70 text-muted-foreground hover:text-foreground",
          )}
          onClick={() => void updateSettings({ autoFailoverLimitedThreads: !autoFailover })}
        >
          {autoFailover ? gt`Auto-switch: On` : gt`Auto-switch: Off`}
        </button>
        <button
          type="button"
          className="inline-flex items-center gap-0.5 rounded-md border border-border/70 bg-background/70 px-1.5 py-0.5 text-2xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          onClick={() => {
            onRequestClose();
            void navigate({ to: "/settings/account-pool" });
          }}
        >
          <PlusIcon className="size-2.5" aria-hidden />
          <T>Pool</T>
        </button>
      </div>
    </div>
  );
}
