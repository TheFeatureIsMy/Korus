import {
  AuthProvidersManageScope,
  defaultInstanceIdForDriver,
  isProviderAvailable,
  PROVIDER_DISPLAY_NAMES,
  ProviderDriverKind,
  type EnvironmentId,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { pickModelSelection } from "@t3tools/shared/model";
import {
  accountPlanLabel,
  accountSeatWindows,
  exhaustedUsageWindow,
  formatQuotaCount,
  paceRemainingPercent,
  providerQuotaAmount,
  providerRemainingQuotaPercent,
  remainingPercent,
  resetCountdown,
  usageWindowAmount,
} from "@t3tools/shared/usageLimits";
import { quotaAmountText } from "@t3tools/shared/usageLimitsCopy";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { LayersIcon, Loader2Icon, LogOutIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { type CSSProperties, type MouseEvent, useEffect, useRef, useState } from "react";

import {
  useClientSettings,
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
  useUpdateEnvironmentSettings,
} from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { ensureLocalApi } from "../../localApi";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useEnvironmentProviders, useEnvironments } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon, providerTextColor } from "../chat/ProviderInstanceIcon";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { WizardHeader, WizardPopup } from "../ui/wizard";
import { AddProviderInstanceDialog } from "./AddProviderInstanceDialog";
import { ProviderWizardAuthenticationStep } from "./ProviderWizardAuthenticationStep";
import { RedactedSensitiveText } from "./RedactedSensitiveText";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME, SettingResetButton } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

interface NativeAccountPoolSectionProps {
  readonly environmentId: EnvironmentId;
  readonly readOnly: boolean;
}

const QUICK_CONNECT_DRIVERS: ReadonlyArray<{
  readonly driver: ProviderDriverKind;
  readonly accent: string;
}> = [
  { driver: ProviderDriverKind.make("codex"), accent: "#38c996" },
  { driver: ProviderDriverKind.make("antigravity"), accent: "#5bb5f0" },
  { driver: ProviderDriverKind.make("claudeAgent"), accent: "#df8b5c" },
  { driver: ProviderDriverKind.make("qoder"), accent: "#a78bfa" },
  { driver: ProviderDriverKind.make("kimi"), accent: "#7f8cf8" },
];

const DRIVER_PLATE_THEME: Readonly<
  Record<string, { readonly accent: string; readonly m1: string; readonly m2: string }>
> = {
  codex: { accent: "#38c996", m1: "#0e241e", m2: "#173a30" },
  antigravity: { accent: "#5bb5f0", m1: "#0f2030", m2: "#18344d" },
  claudeAgent: { accent: "#df8b5c", m1: "#291811", m2: "#3d2419" },
  qoder: { accent: "#a78bfa", m1: "#1d162e", m2: "#2d2247" },
  kimi: { accent: "#7f8cf8", m1: "#151830", m2: "#21264a" },
  grok: { accent: "#e879a9", m1: "#291423", m2: "#3f1d35" },
  cursor: { accent: "#94a3b8", m1: "#181c24", m2: "#262c38" },
};

const DEFAULT_PLATE_THEME = { accent: "#8c919e", m1: "#171920", m2: "#232732" };

function harnessLabel(driver: ProviderDriverKind): string {
  return PROVIDER_DISPLAY_NAMES[driver] ?? driver;
}

function sharesWithGateway(instance: { readonly shareWithGateway?: boolean } | undefined): boolean {
  return instance?.shareWithGateway !== false;
}

function instanceBinaryPath(config: unknown): string | null {
  if (!config || typeof config !== "object") return null;
  const value = (config as { readonly binaryPath?: unknown }).binaryPath;
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function accountIdentityKey(provider: ServerProvider): string {
  const email = provider.auth.email?.trim().toLowerCase();
  return email ? `${provider.driver}:${email}` : `${provider.driver}:${provider.instanceId}`;
}

function formatResetDuration(ms: number): string {
  const totalMinutes = Math.max(1, Math.round(ms / 60_000));
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

function seatQuotaCaption(window: ServerProviderUsageWindow): string {
  const amount = usageWindowAmount(window);
  if (amount) {
    return `${window.label} ${formatQuotaCount(amount.used)} / ${formatQuotaCount(amount.allowance)}`;
  }
  return `${window.label} ${remainingPercent(window)}%`;
}

export function NativeAccountPoolSection({
  environmentId,
  readOnly,
}: NativeAccountPoolSectionProps) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const searchableSetting = useSearchableSetting();
  const settings = useEnvironmentSettings(environmentId);
  const clientSettings = useClientSettings();
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const { environments } = useEnvironments();
  const providersByEnvironment = useEnvironmentProviders();

  const [addAccountState, setAddAccountState] = useState<{
    readonly open: boolean;
    readonly key: number;
    readonly driver: ProviderDriverKind | null;
    readonly showMore: boolean;
  }>({ open: false, key: 0, driver: null, showMore: false });
  const [authDialogInstanceId, setAuthDialogInstanceId] = useState<ProviderInstanceId | null>(null);
  const [activeDriver, setActiveDriver] = useState<ProviderDriverKind | null>(null);
  const [selectedInstanceId, setSelectedInstanceId] = useState<ProviderInstanceId | null>(null);
  const [workbenchTab, setWorkbenchTab] = useState<"account" | "failover" | "engine">("account");
  const [stackedCards, setStackedCards] = useState(false);
  const [togglingInstanceId, setTogglingInstanceId] = useState<ProviderInstanceId | null>(null);
  const [sharingInstanceId, setSharingInstanceId] = useState<ProviderInstanceId | null>(null);
  const [signingOutInstanceId, setSigningOutInstanceId] = useState<ProviderInstanceId | null>(null);
  const [refreshingAccounts, setRefreshingAccounts] = useState(false);
  const [removing, setRemoving] = useState<{
    readonly instanceId: ProviderInstanceId;
    readonly stage: "starting" | "signingOut" | "removing";
  } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps quota reset countdowns live via a 30s clock timer while mounted
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const logout = useAtomCommand(serverEnvironment.logoutProviderAuth, {
    reportFailure: false,
    reportDefect: false,
  });
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });

  const handleRefreshAccounts = async () => {
    if (refreshingAccounts) return;
    setRefreshingAccounts(true);
    const result = await refreshProviders({ environmentId, input: {} });
    setRefreshingAccounts(false);
    setNow(Date.now());
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not refresh account status`,
        description: failure instanceof Error ? failure.message : gt`The refresh request failed.`,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Account status refreshed`,
    });
  };

  const autoRefreshedRef = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- triggers an initial provider status refresh once when opening account pool settings
  useEffect(() => {
    if (autoRefreshedRef.current) return;
    autoRefreshedRef.current = true;
    void refreshProviders({ environmentId, input: {} });
  }, [environmentId, refreshProviders]);

  const openAddAccount = (driver: ProviderDriverKind | null, showMore = false) => {
    setAddAccountState((prev) => ({
      open: true,
      key: prev.key + 1,
      driver,
      showMore,
    }));
  };

  const environment = environments.find((entry) => entry.environmentId === environmentId);
  const environmentLabel = environment?.entry.target.label ?? environmentId;
  const providers = providersByEnvironment.get(environmentId) ?? EMPTY_SERVER_PROVIDERS;

  const visibleProviders = providers.filter(
    (provider) =>
      provider.driver !== "replay" &&
      (provider.auth.status === "authenticated" || (provider.enabled && provider.installed)),
  );
  const readyProviders = visibleProviders.filter(
    (provider) =>
      provider.enabled &&
      provider.installed &&
      provider.auth.status !== "unauthenticated" &&
      isProviderAvailable(provider),
  );
  const healthyProviders = readyProviders.filter(
    (provider) => exhaustedUsageWindow(provider, now) === undefined,
  );
  const uniqueHealthyProviders = healthyProviders.filter(
    (provider, index, all) =>
      all.findIndex(
        (candidate) => accountIdentityKey(candidate) === accountIdentityKey(provider),
      ) === index,
  );
  const sharedHealthyCount = uniqueHealthyProviders.filter((provider) =>
    sharesWithGateway(settings.providerInstances[provider.instanceId]),
  ).length;
  const accountKeyCounts = new Map<string, number>();
  for (const provider of visibleProviders) {
    const key = accountIdentityKey(provider);
    accountKeyCounts.set(key, (accountKeyCounts.get(key) ?? 0) + 1);
  }
  const isDuplicateAccount = (provider: ServerProvider) =>
    (accountKeyCounts.get(accountIdentityKey(provider)) ?? 0) > 1;
  const duplicateProviders = visibleProviders.filter(isDuplicateAccount);

  const groupedByDriver = new Map<ProviderDriverKind, ServerProvider[]>();
  for (const provider of visibleProviders) {
    const existing = groupedByDriver.get(provider.driver);
    if (existing) {
      existing.push(provider);
    } else {
      groupedByDriver.set(provider.driver, [provider]);
    }
  }
  const driverGroups = [...groupedByDriver.entries()];

  const effectiveDriver: ProviderDriverKind | null =
    activeDriver && groupedByDriver.has(activeDriver)
      ? activeDriver
      : (driverGroups[0]?.[0] ?? null);

  const activeGroupProviders = effectiveDriver ? (groupedByDriver.get(effectiveDriver) ?? []) : [];

  // Rank seats in the active engine pool mirroring backend highest-quota failover order.
  const rankedActiveProviders = [...activeGroupProviders].toSorted((left, right) => {
    const leftHealthy =
      left.enabled &&
      left.installed &&
      left.auth.status === "authenticated" &&
      isProviderAvailable(left) &&
      exhaustedUsageWindow(left, now) === undefined
        ? 1
        : 0;
    const rightHealthy =
      right.enabled &&
      right.installed &&
      right.auth.status === "authenticated" &&
      isProviderAvailable(right) &&
      exhaustedUsageWindow(right, now) === undefined
        ? 1
        : 0;
    if (leftHealthy !== rightHealthy) return rightHealthy - leftHealthy;
    const leftRem = providerRemainingQuotaPercent(left, now) ?? -1;
    const rightRem = providerRemainingQuotaPercent(right, now) ?? -1;
    return rightRem - leftRem;
  });

  const selectedProvider =
    rankedActiveProviders.find((p) => p.instanceId === selectedInstanceId) ??
    rankedActiveProviders[0] ??
    null;

  const instanceEntries = providerInstanceEntriesFor(providers, settings, null);
  const instanceEntryById = new Map(instanceEntries.map((entry) => [entry.instanceId, entry]));
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    { ...settings, ...clientSettings },
    providers,
  );

  const fallbackSelection = settings.fallbackModelSelection;
  const pickerDefaultSelection =
    fallbackSelection ??
    (readyProviders[0] && readyProviders[0].models[0]
      ? {
          instanceId: readyProviders[0].instanceId,
          model: readyProviders[0].models[0].slug,
        }
      : null);

  const handleToggleAccountEnabled = async (provider: ServerProvider, nextEnabled: boolean) => {
    const config = settings.providerInstances[provider.instanceId] ?? { driver: provider.driver };
    setTogglingInstanceId(provider.instanceId);
    const result = await persistProviderInstance({
      operation: "upsert",
      instanceId: provider.instanceId,
      instance: {
        ...config,
        enabled: nextEnabled,
      },
    });
    setTogglingInstanceId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: gt`Could not update account status`,
      });
    }
  };

  const handleToggleShareWithGateway = async (provider: ServerProvider, nextShared: boolean) => {
    const config = settings.providerInstances[provider.instanceId] ?? { driver: provider.driver };
    setSharingInstanceId(provider.instanceId);
    const result = await persistProviderInstance({
      operation: "upsert",
      instanceId: provider.instanceId,
      instance: {
        ...config,
        shareWithGateway: nextShared,
      },
    });
    setSharingInstanceId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: gt`Could not update gateway sharing`,
      });
      return;
    }
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: nextShared
          ? gt`Shared this seat with the external gateway`
          : gt`Stopped sharing this seat outside Korus`,
      });
    }
  };

  const commitAccountAlias = async (provider: ServerProvider, alias: string) => {
    const trimmed = alias.trim();
    const config = settings.providerInstances[provider.instanceId] ?? { driver: provider.driver };
    const current = config.displayName ?? "";
    if (trimmed === current) return;
    const { displayName: _displayName, ...rest } = config;
    const result = await persistProviderInstance({
      operation: "upsert",
      instanceId: provider.instanceId,
      instance: trimmed.length > 0 ? { ...rest, displayName: trimmed } : rest,
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: gt`Could not update the display alias`,
      });
    }
  };

  const handleSignOut = async (provider: ServerProvider) => {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt`Sign out of ${{ account: resolveProviderInstanceDisplayName(provider) }}? Running threads that use this account will stop until you sign in again. Thread history is kept.`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    setSigningOutInstanceId(provider.instanceId);
    const result = await logout({
      environmentId,
      input: { instanceId: provider.instanceId },
    });
    setSigningOutInstanceId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not sign out`,
        description: failure instanceof Error ? failure.message : gt`The sign-out request failed.`,
      });
    }
  };

  const handleRemoveAccount = async (provider: ServerProvider) => {
    const isDefault = provider.instanceId === defaultInstanceIdForDriver(provider.driver);
    const confirmed = await ensureLocalApi().dialogs.confirm(
      isDefault
        ? gt`Remove ${{ account: resolveProviderInstanceDisplayName(provider) }} from the account pool? This signs the account out. Thread history is kept.`
        : gt`Remove ${{ account: resolveProviderInstanceDisplayName(provider) }}? This signs the account out and deletes its saved settings. Thread history is kept.`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    setRemoving({ instanceId: provider.instanceId, stage: "starting" });
    const stageTimer = setTimeout(() => {
      setRemoving((current) =>
        current?.instanceId === provider.instanceId && current.stage === "starting"
          ? { ...current, stage: "signingOut" }
          : current,
      );
    }, 1500);
    if (provider.auth.status === "authenticated") {
      const result = await logout({ environmentId, input: { instanceId: provider.instanceId } });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        clearTimeout(stageTimer);
        setRemoving(null);
        const failure = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not remove account`,
          description:
            failure instanceof Error ? failure.message : gt`The sign-out request failed.`,
        });
        return;
      }
    }
    clearTimeout(stageTimer);
    setRemoving({ instanceId: provider.instanceId, stage: "removing" });
    const config = settings.providerInstances[provider.instanceId] ?? { driver: provider.driver };
    const result = await persistProviderInstance(
      isDefault
        ? {
            operation: "upsert",
            instanceId: provider.instanceId,
            instance: { ...config, enabled: false, hidden: true },
          }
        : { operation: "remove", instanceId: provider.instanceId },
    );
    setRemoving(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not remove account`,
        description: failure instanceof Error ? failure.message : gt`The settings update failed.`,
      });
      return;
    }
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: gt`Seat removed. The external gateway takes it offline too.`,
      });
    }
  };

  const handlePlatePointerMove = (event: MouseEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty("--mx", `${event.clientX - rect.left}px`);
    event.currentTarget.style.setProperty("--my", `${event.clientY - rect.top}px`);
  };

  const activePlateTheme =
    (effectiveDriver ? DRIVER_PLATE_THEME[effectiveDriver] : undefined) ?? DEFAULT_PLATE_THEME;
  const activeReadyCount = rankedActiveProviders.filter(
    (p) =>
      p.enabled &&
      p.installed &&
      p.auth.status === "authenticated" &&
      isProviderAvailable(p) &&
      exhaustedUsageWindow(p, now) === undefined,
  ).length;

  return (
    <div {...searchableSetting("account-pool")} className="space-y-5">
      {/* 1. Quiet Architectural Masthead + Preserved Bounce Cards Quick-Bind */}
      <header className="flex flex-wrap items-end justify-between gap-6 border-b border-border/70 pb-5">
        <div className="max-w-xl space-y-2">
          <h2 className="text-xl font-semibold tracking-tight text-foreground">
            <T>Agents & accounts</T>
          </h2>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {uniqueHealthyProviders.length > 0 ? (
              <T>
                <strong className="font-semibold text-foreground">
                  <Var>{uniqueHealthyProviders.length}</Var> healthy seats
                </strong>{" "}
                ready,{" "}
                <strong className="font-semibold text-foreground">
                  <Var>{sharedHealthyCount}</Var>
                </strong>{" "}
                of them shared with the external gateway. Sign-in, quota, and automatic failover for
                every engine are managed here.
              </T>
            ) : (
              <T>
                Sign in once here. The same seat fails over inside Korus and can be shared with
                external CLI and IDE tools.
              </T>
            )}
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            {!readOnly ? (
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
                <Switch
                  aria-label={gt`Enable automatic account pool failover`}
                  checked={settings.autoFailoverLimitedThreads}
                  onCheckedChange={(checked) =>
                    void updateSettings({ autoFailoverLimitedThreads: Boolean(checked) })
                  }
                />
                <span>
                  <T>Fail over when limited</T>
                </span>
              </label>
            ) : (
              <Badge variant={settings.autoFailoverLimitedThreads ? "success" : "secondary"}>
                {settings.autoFailoverLimitedThreads ? (
                  <T>Auto-failover on</T>
                ) : (
                  <T>Auto-failover off</T>
                )}
              </Badge>
            )}
            <Button
              size="xs"
              variant="ghost"
              onClick={() => void navigate({ to: "/settings/gateway" })}
            >
              <T>Share with external CLI / IDE</T>
            </Button>
          </div>
        </div>

        {/* Official-icon Quick-Connect Engine Deck */}
        {!readOnly && canManageProviders ? (
          <div className="flex flex-col items-start gap-2">
            <span className="text-2xs text-muted-foreground">
              <T>Click an engine to connect a new seat</T>
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {QUICK_CONNECT_DRIVERS.map((item) => {
                const iconColor = providerTextColor(item.driver);
                const label = harnessLabel(item.driver);
                return (
                  <button
                    key={item.driver}
                    type="button"
                    onClick={() => openAddAccount(item.driver, false)}
                    className="flex h-[74px] w-[82px] cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border border-border/80 bg-card px-1.5 py-2 text-foreground shadow-xs transition-[transform,border-color,background-color,box-shadow] duration-150 ease-out hover:-translate-y-0.5 hover:border-foreground/30 hover:bg-accent/40 hover:shadow-sm focus-visible:outline-none focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span
                      className={cn(
                        "flex size-8 items-center justify-center rounded-lg border border-border/60 bg-muted/35",
                        iconColor.className,
                      )}
                      style={iconColor.style}
                    >
                      <ProviderInstanceIcon
                        driverKind={item.driver}
                        displayName={label}
                        showBadge={false}
                        className="z-0"
                        iconClassName="size-5"
                      />
                    </span>
                    <span className="max-w-full truncate text-2xs font-medium">{label}</span>
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => openAddAccount(null, true)}
                className="flex h-[74px] w-[72px] cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-border/80 bg-card px-1.5 py-2 text-muted-foreground shadow-xs transition-[transform,border-color,background-color,box-shadow] duration-150 ease-out hover:-translate-y-0.5 hover:border-foreground/30 hover:bg-accent/40 hover:text-foreground hover:shadow-sm focus-visible:outline-none focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex size-8 items-center justify-center rounded-lg border border-border/70 bg-muted/35">
                  <PlusIcon className="size-4" aria-hidden />
                </span>
                <span className="text-2xs font-medium">
                  <T>More</T>
                </span>
              </button>
            </div>
          </div>
        ) : null}
      </header>

      {/* 2. Quiet Pool Hygiene Line (shown only when duplicate sign-ins exist) */}
      {duplicateProviders.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-3 text-xs text-muted-foreground">
          <div className="flex items-center gap-2">
            <span className="size-1.5 rounded-full bg-warning" aria-hidden />
            <span>
              <T>
                <Var>{duplicateProviders.length}</Var> entries share an email with another account
                and will be skipped during auto-failover.
              </T>
            </span>
          </div>
          {duplicateProviders[0] ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                const firstDup = duplicateProviders[0]!;
                setActiveDriver(firstDup.driver);
                setSelectedInstanceId(firstDup.instanceId);
              }}
            >
              <T>Inspect duplicate</T>
            </Button>
          ) : null}
        </div>
      ) : null}

      {/* 3. Flat Underline Engine Pool Tabs + Split Master-Detail Workspace */}
      {visibleProviders.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-border/80 px-6 py-12 text-center">
          <div className="text-sm font-medium text-foreground">
            <T>No accounts connected yet</T>
          </div>
          <p className="max-w-md text-xs text-muted-foreground">
            <T>
              Add an account from the engine deck above to monitor quota windows and enable
              automatic failover across sibling seats.
            </T>
          </p>
          {!readOnly && canManageProviders ? (
            <Button size="xs" variant="default" onClick={() => openAddAccount(null, false)}>
              <PlusIcon className="size-3.5" aria-hidden />
              <T>Add first account</T>
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="space-y-6">
          {/* Underline Engine Pool Nav */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70">
            <div className="flex flex-wrap items-center gap-1" role="tablist">
              {driverGroups.map(([driver, group]) => {
                const isCurrent = driver === effectiveDriver;
                const theme = DRIVER_PLATE_THEME[driver] ?? DEFAULT_PLATE_THEME;
                return (
                  <button
                    key={driver}
                    type="button"
                    role="tab"
                    aria-selected={isCurrent}
                    onClick={() => {
                      setActiveDriver(driver);
                      setSelectedInstanceId(null);
                    }}
                    className={cn(
                      "relative inline-flex cursor-pointer items-center gap-2 px-3 py-2.5 text-xs transition-colors",
                      isCurrent
                        ? "font-semibold text-foreground"
                        : "font-medium text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <span>{harnessLabel(driver)}</span>
                    <span className="text-2xs text-muted-foreground tabular-nums">
                      {group.length}
                    </span>
                    {isCurrent ? (
                      <span
                        aria-hidden
                        className="absolute right-3 bottom-0 left-3 h-0.5 rounded-t-full"
                        style={{ backgroundColor: theme.accent }}
                      />
                    ) : null}
                  </button>
                );
              })}
            </div>

            {rankedActiveProviders.length > 1 ? (
              <Button
                size="xs"
                variant="ghost"
                className="mb-1"
                onClick={() => setStackedCards((prev) => !prev)}
              >
                <LayersIcon className="size-3" aria-hidden />
                {stackedCards ? <T>Expand cards</T> : <T>Stack cards</T>}
              </Button>
            ) : null}
          </div>

          {/* Master-Detail Split Workspace */}
          <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[minmax(0,410px)_minmax(0,1fr)]">
            {/* Left: Physical Titanium Identity Plate Rail */}
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>
                  <T>
                    <strong className="font-semibold text-foreground">
                      <Var>{activeReadyCount}</Var> / <Var>{rankedActiveProviders.length}</Var>
                    </strong>{" "}
                    available in <Var>{effectiveDriver ? harnessLabel(effectiveDriver) : ""}</Var>{" "}
                    pool
                  </T>
                </span>
                {!readOnly && canManageProviders && effectiveDriver ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => openAddAccount(effectiveDriver, false)}
                  >
                    <PlusIcon className="size-3" aria-hidden />
                    <T>Add seat</T>
                  </Button>
                ) : null}
              </div>

              <div className={cn("group/stack flex flex-col gap-3", stackedCards && "gap-0")}>
                {rankedActiveProviders.map((provider, idx) => {
                  const remaining = providerRemainingQuotaPercent(provider, now);
                  const quotaAmount =
                    provider.enabled && provider.auth.status === "authenticated"
                      ? providerQuotaAmount(provider, now)
                      : null;
                  const exhaustedWindow = exhaustedUsageWindow(provider, now);
                  const countdown = exhaustedWindow ? resetCountdown(exhaustedWindow, now) : null;
                  const resetLabel =
                    countdown?.kind === "in" ? formatResetDuration(countdown.ms) : null;
                  const displayLabel = resolveProviderInstanceDisplayName(provider);
                  const accountEmail = provider.auth.email?.trim() || null;
                  const planLabel = accountPlanLabel(provider.auth.label);
                  const needsSignIn = provider.auth.status !== "authenticated";
                  const isDisabled = !provider.enabled;
                  const seatWindows =
                    isDisabled || needsSignIn
                      ? []
                      : accountSeatWindows(provider.usageLimits?.windows ?? []);
                  const isUnavailable = !provider.installed || !isProviderAvailable(provider);
                  const isDuplicate = isDuplicateAccount(provider);
                  const isPrimaryReady =
                    idx === 0 && !isDisabled && !needsSignIn && !isUnavailable && !exhaustedWindow;
                  const isSelected = selectedProvider?.instanceId === provider.instanceId;
                  const instanceEntry = instanceEntryById.get(provider.instanceId);

                  const roleLabel = isDisabled
                    ? gt`Paused`
                    : needsSignIn
                      ? gt`Sign in required`
                      : isUnavailable
                        ? gt`Unavailable`
                        : exhaustedWindow
                          ? resetLabel
                            ? gt`Cooldown ${resetLabel}`
                            : gt`Limit reached`
                          : isDuplicate
                            ? gt`Duplicate email`
                            : isPrimaryReady
                              ? gt`Primary seat`
                              : gt`Standby #${String(idx + 1)}`;

                  return (
                    <article
                      key={provider.instanceId}
                      onClick={() => setSelectedInstanceId(provider.instanceId)}
                      onMouseMove={isPrimaryReady ? handlePlatePointerMove : undefined}
                      style={
                        {
                          "--ec": activePlateTheme.accent,
                          background: isPrimaryReady
                            ? `radial-gradient(240px circle at 90% 8%, rgba(255,255,255,0.11), transparent 55%) padding-box, linear-gradient(142deg, ${activePlateTheme.m1}, ${activePlateTheme.m2}) padding-box, radial-gradient(240px circle at var(--mx, 25%) var(--my, 15%), ${activePlateTheme.accent}, rgba(255,255,255,0.16) 68%) border-box`
                            : `radial-gradient(240px circle at 90% 8%, rgba(255,255,255,0.10), transparent 55%), linear-gradient(142deg, ${activePlateTheme.m1}, ${activePlateTheme.m2})`,
                        } as CSSProperties
                      }
                      className={cn(
                        "relative flex h-[182px] cursor-pointer flex-col justify-between rounded-2xl p-4 text-white/95 shadow-md transition-all duration-200 ease-out select-none",
                        isPrimaryReady
                          ? "border-2 border-transparent shadow-lg"
                          : "border border-white/15 shadow-lg",
                        stackedCards && idx > 0 && "-mt-28 group-hover/stack:-mt-7",
                        isSelected && "translate-x-1 ring-1 ring-white/30",
                        "hover:z-20 hover:-translate-y-1",
                        isDisabled && "grayscale brightness-75",
                        exhaustedWindow && !isDisabled && "saturate-50 brightness-90",
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <div className="flex size-7 items-center justify-center rounded-lg border border-white/15 bg-black/25">
                            <ProviderInstanceIcon
                              driverKind={provider.driver}
                              displayName={displayLabel}
                              accentColor={provider.accentColor}
                              acpRegistryAgentId={instanceEntry?.acpRegistryAgentId}
                              acpRegistryIconUrl={instanceEntry?.acpRegistryIconUrl}
                              className="size-4"
                            />
                          </div>
                          <span className="text-2xs font-medium text-white/75">
                            {planLabel ?? harnessLabel(provider.driver)}
                          </span>
                        </div>
                        <span
                          className={cn(
                            "rounded-full border px-2 py-0.5 text-2xs font-medium",
                            isPrimaryReady
                              ? "border-white/35 bg-black/35 text-white"
                              : exhaustedWindow || isDuplicate || needsSignIn
                                ? "border-warning/40 bg-warning/20 text-warning-foreground"
                                : "border-white/15 bg-black/25 text-white/80",
                          )}
                        >
                          {roleLabel}
                        </span>
                      </div>

                      <div className="flex items-end justify-between gap-3">
                        <div className="min-w-0">
                          <div className="truncate text-base font-semibold tracking-tight text-white">
                            {displayLabel}
                          </div>
                          <div className="truncate text-xs text-white/65">
                            {accountEmail ?? provider.instanceId}
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className="text-lg font-bold tracking-tight text-white tabular-nums">
                            {quotaAmount
                              ? `${formatQuotaCount(quotaAmount.used)} / ${formatQuotaCount(quotaAmount.allowance)}`
                              : remaining !== null && !isDisabled && !needsSignIn
                                ? `${remaining}%`
                                : "-"}
                          </div>
                          {quotaAmount ? (
                            <div className="text-2xs text-white/70">
                              {quotaAmount.unit === "credits" ? (
                                <T context="quota unit">credits</T>
                              ) : (
                                <T context="quota unit">tokens</T>
                              )}
                            </div>
                          ) : null}
                          {seatWindows.length > 0 ? (
                            <div className="max-w-40 truncate text-2xs text-white/70 tabular-nums">
                              {seatWindows.length === 1 &&
                              seatWindows[0] &&
                              usageWindowAmount(seatWindows[0])
                                ? seatWindows[0].label
                                : seatWindows.map((window) => seatQuotaCaption(window)).join(" · ")}
                            </div>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-3 text-2xs text-white/70">
                        <span className="truncate">
                          {planLabel ?? harnessLabel(provider.driver)}
                        </span>
                        <span className="truncate">
                          {sharesWithGateway(settings.providerInstances[provider.instanceId]) ? (
                            <T>Shared with gateway</T>
                          ) : (
                            <T>Korus only</T>
                          )}
                        </span>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>

            {/* Right: Permanent Quiet Workbench (3 Sub-Tabs: Account / Auto-failover / Engine & models) */}
            <aside className="space-y-5 lg:border-l lg:border-border/70 lg:pl-8">
              <div
                className="flex items-center gap-1 border-b border-border/70 pb-2.5"
                role="tablist"
              >
                {(
                  [
                    { id: "account", label: gt`Inspect` },
                    { id: "failover", label: gt`Failover & history` },
                    { id: "engine", label: gt`Engine & models` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={workbenchTab === tab.id}
                    onClick={() => setWorkbenchTab(tab.id)}
                    className={cn(
                      "cursor-pointer rounded-md px-2.5 py-1 text-xs transition-colors",
                      workbenchTab === tab.id
                        ? "bg-muted font-semibold text-foreground"
                        : "font-medium text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {selectedProvider
                ? (() => {
                    const displayLabel = resolveProviderInstanceDisplayName(selectedProvider);
                    const accountEmail = selectedProvider.auth.email?.trim() || null;
                    const planLabel = accountPlanLabel(selectedProvider.auth.label);
                    const needsSignIn = selectedProvider.auth.status !== "authenticated";
                    const isDisabled = !selectedProvider.enabled;
                    const windows = accountSeatWindows(selectedProvider.usageLimits?.windows ?? []);
                    const hasConfig = Object.hasOwn(
                      settings.providerInstances,
                      selectedProvider.instanceId,
                    );
                    const isDefaultAccount =
                      selectedProvider.instanceId ===
                      defaultInstanceIdForDriver(selectedProvider.driver);
                    const isRemovingThis = removing?.instanceId === selectedProvider.instanceId;

                    if (workbenchTab === "engine") {
                      return (
                        <div className="space-y-4">
                          <div className="space-y-2">
                            <div className="text-xs font-semibold text-foreground">
                              <T>Engine runtime</T>
                            </div>
                            <p className="text-2xs text-muted-foreground">
                              <T>
                                CLI version, executable path, and the models this engine can run.
                              </T>
                            </p>
                            <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-card/60 px-3 py-2 text-xs">
                              <span className="text-muted-foreground">
                                <T>CLI version</T>
                              </span>
                              <span className="font-medium text-foreground">
                                {selectedProvider.installed
                                  ? selectedProvider.version
                                    ? `${harnessLabel(selectedProvider.driver)} ${selectedProvider.version}`
                                    : gt`Installed`
                                  : gt`Not installed`}
                              </span>
                            </div>
                            {instanceBinaryPath(
                              settings.providerInstances[selectedProvider.instanceId]?.config,
                            ) ? (
                              <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-card/60 px-3 py-2 text-xs">
                                <span className="shrink-0 text-muted-foreground">
                                  <T>Executable path</T>
                                </span>
                                <code className="max-w-[240px] truncate font-mono text-2xs text-foreground">
                                  {instanceBinaryPath(
                                    settings.providerInstances[selectedProvider.instanceId]?.config,
                                  )}
                                </code>
                              </div>
                            ) : null}
                            {selectedProvider.runtimePaths?.homePath ? (
                              <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-card/60 px-3 py-2 text-xs">
                                <span className="text-muted-foreground">
                                  <T>CLI home</T>
                                </span>
                                <code className="max-w-[240px] truncate font-mono text-2xs text-foreground">
                                  {selectedProvider.runtimePaths.homePath}
                                </code>
                              </div>
                            ) : null}
                          </div>

                          <div className="space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-foreground">
                                <T>Available models</T>
                              </span>
                              <span className="text-2xs text-muted-foreground tabular-nums">
                                {selectedProvider.models.length}
                              </span>
                            </div>
                            {selectedProvider.models.length > 0 ? (
                              <div className="flex flex-wrap gap-1.5">
                                {selectedProvider.models.slice(0, 12).map((model) => (
                                  <Badge key={model.slug} variant="outline" size="sm">
                                    {model.name || model.slug}
                                  </Badge>
                                ))}
                              </div>
                            ) : (
                              <p className="text-xs text-muted-foreground">
                                <T>Models appear automatically after signing in.</T>
                              </p>
                            )}
                          </div>
                        </div>
                      );
                    }

                    if (workbenchTab === "account") {
                      return (
                        <div className="space-y-4">
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="truncate text-base font-semibold text-foreground">
                                  {displayLabel}
                                </h3>
                                {planLabel ? (
                                  <Badge variant="secondary" size="sm">
                                    {planLabel}
                                  </Badge>
                                ) : null}
                              </div>
                              {accountEmail ? (
                                <div className="text-xs text-muted-foreground">
                                  <RedactedSensitiveText
                                    value={accountEmail}
                                    ariaLabel={gt`Toggle account email visibility`}
                                    revealTooltip={gt`Click to reveal email`}
                                    hideTooltip={gt`Click to hide email`}
                                  />
                                </div>
                              ) : (
                                <div className="text-xs text-muted-foreground">
                                  {selectedProvider.instanceId}
                                </div>
                              )}
                            </div>

                            <div className="flex items-center gap-2">
                              {!readOnly &&
                              canManageProviders &&
                              (hasConfig || isDefaultAccount) ? (
                                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                                  <Switch
                                    aria-label={gt`Toggle account in pool`}
                                    checked={selectedProvider.enabled}
                                    disabled={
                                      togglingInstanceId === selectedProvider.instanceId ||
                                      isRemovingThis
                                    }
                                    onCheckedChange={(checked) =>
                                      void handleToggleAccountEnabled(
                                        selectedProvider,
                                        Boolean(checked),
                                      )
                                    }
                                  />
                                  <span>
                                    {selectedProvider.enabled ? <T>Active</T> : <T>Paused</T>}
                                  </span>
                                </label>
                              ) : null}
                            </div>
                          </div>

                          <div className="space-y-2 rounded-lg border border-border/60 bg-card/60 px-3 py-2">
                            <div className="text-xs font-medium text-foreground">
                              <T>Gateway share and alias</T>
                            </div>
                            {!readOnly && canManageProviders ? (
                              <label className="flex cursor-pointer items-center justify-between gap-3">
                                <span className="text-2xs text-muted-foreground">
                                  <T>Let the external gateway reuse this sign-in</T>
                                </span>
                                <Switch
                                  aria-label={gt`Share this account with the external gateway`}
                                  checked={sharesWithGateway(
                                    settings.providerInstances[selectedProvider.instanceId],
                                  )}
                                  disabled={
                                    sharingInstanceId === selectedProvider.instanceId ||
                                    isRemovingThis
                                  }
                                  onCheckedChange={(checked) =>
                                    void handleToggleShareWithGateway(
                                      selectedProvider,
                                      Boolean(checked),
                                    )
                                  }
                                />
                              </label>
                            ) : (
                              <p className="text-2xs text-muted-foreground">
                                {sharesWithGateway(
                                  settings.providerInstances[selectedProvider.instanceId],
                                ) ? (
                                  <T>Shared with gateway</T>
                                ) : (
                                  <T>Korus only</T>
                                )}
                              </p>
                            )}
                            {!readOnly && canManageProviders ? (
                              <label className="flex items-center justify-between gap-3">
                                <span className="text-2xs text-muted-foreground">
                                  <T>Display alias</T>
                                </span>
                                <input
                                  key={selectedProvider.instanceId}
                                  className="h-7 w-[200px] rounded-md border border-border/70 bg-background px-2 text-xs text-foreground"
                                  defaultValue={
                                    settings.providerInstances[selectedProvider.instanceId]
                                      ?.displayName ?? displayLabel
                                  }
                                  aria-label={gt`Display alias`}
                                  onBlur={(event) =>
                                    void commitAccountAlias(selectedProvider, event.target.value)
                                  }
                                />
                              </label>
                            ) : null}
                          </div>

                          {isDuplicateAccount(selectedProvider) ? (
                            <p className="text-xs text-warning-foreground">
                              <T>
                                This entry shares an email with another account in the same engine
                                and will be skipped during failover.
                              </T>
                            </p>
                          ) : null}

                          {/* Real Quota Windows Breakdown */}
                          <div className="space-y-2.5 pt-1">
                            {windows.length > 0 && !isDisabled && !needsSignIn ? (
                              windows.map((window) => {
                                const rem = remainingPercent(window);
                                const amount = usageWindowAmount(window);
                                const pace = paceRemainingPercent(window, now);
                                const cd = resetCountdown(window, now);
                                const resetStr =
                                  cd?.kind === "in" ? formatResetDuration(cd.ms) : null;
                                return (
                                  <div key={window.id} className="space-y-1">
                                    <div className="flex items-center justify-between gap-2 text-xs">
                                      <span className="truncate text-muted-foreground">
                                        {window.label}
                                      </span>
                                      <span className="shrink-0 font-medium text-foreground tabular-nums">
                                        {amount ? quotaAmountText(amount, m) : `${rem}%`}
                                        {resetStr ? ` (${resetStr})` : ""}
                                      </span>
                                    </div>
                                    <div className="relative h-1.5 w-full rounded-full bg-muted">
                                      <div
                                        className={cn(
                                          "h-full rounded-full transition-[width]",
                                          rem <= 10
                                            ? "bg-destructive"
                                            : rem <= 25
                                              ? "bg-warning"
                                              : "bg-success",
                                        )}
                                        style={{ width: `${Math.max(0, Math.min(100, rem))}%` }}
                                      />
                                      {pace !== null ? (
                                        <span
                                          aria-hidden
                                          className="absolute -top-0.5 -bottom-0.5 w-0.5 rounded-full bg-foreground/60"
                                          style={{ left: `${Math.max(0, Math.min(100, pace))}%` }}
                                        />
                                      ) : null}
                                    </div>
                                  </div>
                                );
                              })
                            ) : (
                              <p className="text-xs text-muted-foreground">
                                {needsSignIn ? (
                                  <T>Sign in to inspect live quota windows for this seat.</T>
                                ) : isDisabled ? (
                                  <T>Paused seats are excluded from automatic failover.</T>
                                ) : (
                                  <T>Quota windows are not reported by this provider.</T>
                                )}
                              </p>
                            )}
                          </div>

                          {/* Seat Actions */}
                          {!readOnly ? (
                            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3">
                              <div className="flex flex-wrap items-center gap-2">
                                <Button
                                  size="xs"
                                  variant={needsSignIn ? "default" : "outline"}
                                  disabled={isRemovingThis || (!needsSignIn && refreshingAccounts)}
                                  onClick={() =>
                                    needsSignIn
                                      ? setAuthDialogInstanceId(selectedProvider.instanceId)
                                      : void handleRefreshAccounts()
                                  }
                                >
                                  {needsSignIn ? <T>Sign in</T> : <T>Refresh quota</T>}
                                </Button>
                                {!needsSignIn ? (
                                  <Button
                                    size="xs"
                                    variant="ghost"
                                    disabled={
                                      signingOutInstanceId === selectedProvider.instanceId ||
                                      isRemovingThis
                                    }
                                    onClick={() => void handleSignOut(selectedProvider)}
                                  >
                                    <LogOutIcon className="size-3.5" aria-hidden />
                                    <T>Sign out</T>
                                  </Button>
                                ) : null}
                              </div>

                              {canManageProviders ? (
                                <div className="flex items-center gap-2">
                                  {isRemovingThis ? (
                                    <span className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                                      <Loader2Icon className="size-3 animate-spin" aria-hidden />
                                      {removing.stage === "starting"
                                        ? gt`Preparing ${{ provider: harnessLabel(selectedProvider.driver) }}…`
                                        : removing.stage === "signingOut"
                                          ? gt`Signing out…`
                                          : gt`Removing account…`}
                                    </span>
                                  ) : null}
                                  <Button
                                    size="xs"
                                    variant="ghost-destructive"
                                    disabled={isRemovingThis}
                                    onClick={() => void handleRemoveAccount(selectedProvider)}
                                  >
                                    <Trash2Icon className="size-3.5" aria-hidden />
                                    <T>Remove</T>
                                  </Button>
                                </div>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      );
                    }

                    return (
                      /* Global Fallback & Auto-Resume Policy (Quiet, Zero Redundant Switches) */
                      <div id="native-account-pool-routing" className="space-y-4">
                        <div className="text-xs font-semibold text-foreground">
                          <T>Cross-engine handoff and recovery</T>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="space-y-0.5">
                            <div className="text-xs font-medium text-foreground">
                              <T>Cross-engine fallback model</T>
                            </div>
                            <p className="text-2xs text-muted-foreground">
                              <T>
                                Takes over automatically when every seat in the current engine is
                                exhausted.
                              </T>
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5">
                            {!readOnly && fallbackSelection !== null ? (
                              <SettingResetButton
                                ariaLabel={gt`Clear cross-engine fallback model`}
                                onClick={() =>
                                  void updateSettings({ fallbackModelSelection: null })
                                }
                              />
                            ) : null}
                            {pickerDefaultSelection ? (
                              <ProviderModelPicker
                                environmentId={environmentId}
                                activeInstanceId={pickerDefaultSelection.instanceId}
                                model={pickerDefaultSelection.model}
                                lockedProvider={null}
                                instanceEntries={instanceEntries}
                                modelOptionsByInstance={modelOptionsByInstance}
                                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                                triggerAriaLabel={gt`Cross-engine fallback model`}
                                disabled={readOnly}
                                {...(fallbackSelection === null ? { triggerLabel: gt`None` } : {})}
                                onInstanceModelChange={(instanceId, model) =>
                                  void updateSettings({
                                    fallbackModelSelection: pickModelSelection(
                                      fallbackSelection,
                                      instanceId,
                                      model,
                                    ),
                                  })
                                }
                              />
                            ) : (
                              <span className="text-xs text-muted-foreground">
                                <T>Sign in at least one account first</T>
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-3 pt-1">
                          <div className="space-y-0.5">
                            <div className="text-xs font-medium text-foreground">
                              <T>Auto-resume after quota reset</T>
                            </div>
                            <p className="text-2xs text-muted-foreground">
                              <T>
                                When all seats are exhausted, resume paused threads automatically
                                once the quota window resets.
                              </T>
                            </p>
                          </div>
                          <Switch
                            aria-label={gt`Auto-resume after quota reset`}
                            checked={settings.autoResumeLimitedThreads}
                            disabled={readOnly}
                            onCheckedChange={(checked) =>
                              void updateSettings({ autoResumeLimitedThreads: Boolean(checked) })
                            }
                          />
                        </div>
                      </div>
                    );
                  })()
                : null}
            </aside>
          </div>
        </div>
      )}

      <AddProviderInstanceDialog
        key={addAccountState.key}
        open={addAccountState.open}
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        onOpenChange={(open) =>
          setAddAccountState((prev) => ({
            ...prev,
            open,
          }))
        }
        onCreated={(instanceId, driver) => {
          setActiveDriver(driver);
          setSelectedInstanceId(instanceId);
        }}
        initialDriver={addAccountState.driver}
        showMoreProviders={addAccountState.showMore}
        continueToSignIn
        accountMode
      />

      <Dialog
        open={authDialogInstanceId !== null}
        onOpenChange={(open) => {
          if (!open) setAuthDialogInstanceId(null);
        }}
      >
        <WizardPopup>
          <WizardHeader title={gt`Sign in to account`} />
          {authDialogInstanceId ? (
            <ProviderWizardAuthenticationStep
              environmentId={environmentId}
              environmentLabel={environmentLabel}
              instanceId={authDialogInstanceId}
              onFinish={() => setAuthDialogInstanceId(null)}
            />
          ) : null}
        </WizardPopup>
      </Dialog>
    </div>
  );
}
