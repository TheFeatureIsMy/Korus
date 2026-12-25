import type {
  EnvironmentId,
  SecretReference,
  UnifiedSettings,
  UsageLimitHttpAdapter,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { useId, useState } from "react";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { sourceIdFromUrl, type UsageLimitSourcePreset } from "./AddUsageLimitSourceDialog.logic";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";
import { Label } from "../ui/label";

/** Send the management key once to server secret storage; settings retain only a redaction marker. */
export function AddUsageLimitSourceDialog({
  open,
  onOpenChange,
  environmentId,
  environmentLabel,
  sources,
  kind = "cliproxy",
  preset,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly kind?: "cliproxy" | "http";
  readonly preset?: UsageLimitSourcePreset;
  readonly sources: UnifiedSettings["usageLimitSources"];
}) {
  const gt = useGT();
  const m = useMessages();
  const formId = useId();
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const adapter: UsageLimitHttpAdapter = preset?.adapter ?? "generic";
  const isBuiltInAdapter = kind === "http" && adapter !== "generic";
  const [label, setLabel] = useState(() => (preset?.defaultLabel ? m(preset.defaultLabel) : ""));
  const [url, setUrl] = useState(() => preset?.defaultUrl ?? "");
  const secretSources = useSecretSources(environmentId);
  const [keyDraft, setKeyDraft] = useState<string | SecretReference>("");
  const [keyValid, setKeyValid] = useState(true);
  const managementKey = typeof keyDraft === "string" ? keyDraft.trim() : keyDraft;
  const trimmedUrl = url.trim();
  const http = kind === "http";
  const endpoint = URL.parse(trimmedUrl);
  const canSave =
    keyValid &&
    (http
      ? endpoint !== null &&
        /^https?:$/.test(endpoint.protocol) &&
        !endpoint.username &&
        !endpoint.password
      : trimmedUrl.length > 0 && managementKey !== "");

  const reset = () => {
    setLabel(preset?.defaultLabel ? m(preset.defaultLabel) : "");
    setUrl(preset?.defaultUrl ?? "");
    setKeyDraft("");
    setKeyValid(true);
  };

  const save = () => {
    if (!canSave) return;
    const trimmedLabel = label.trim();
    const id = sourceIdFromUrl(trimmedUrl, sources, kind, {
      adapter,
      ...(trimmedLabel ? { label: trimmedLabel } : {}),
    });
    updateSettings({
      usageLimitSources: {
        [id]: {
          kind,
          ...(isBuiltInAdapter ? { adapter } : {}),
          ...(trimmedLabel ? { label: trimmedLabel } : {}),
          url: trimmedUrl,
          managementKey,
          enabled: true,
        },
      },
    });
    reset();
    onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {isBuiltInAdapter && preset ? (
              <T>
                Add <Var>{m(preset.menuLabel)}</Var> quota source
              </T>
            ) : http ? (
              <T>Add an HTTP quota source</T>
            ) : (
              <T>Add a CLIProxyAPI hub</T>
            )}
          </DialogTitle>
          <DialogDescription>
            {http ? (
              <T>
                Read quotas from an endpoint on <Var>{environmentLabel}</Var>.
              </T>
            ) : (
              <T>
                Show the quota of every Codex, Claude, and Grok account the hub pools, next to the
                providers on <Var>{environmentLabel}</Var>. The key stays on that server.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="usage-source-url">
                {http ? <T>Endpoint URL</T> : <T>Hub URL</T>}
              </Label>
              <Input
                id="usage-source-url"
                placeholder="https://hub.example.ts.net:8318"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                autoFocus={!isBuiltInAdapter}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="usage-source-key">
                {isBuiltInAdapter ? (
                  <T>API token (optional)</T>
                ) : http ? (
                  <T>Bearer token (optional)</T>
                ) : (
                  <T>Management key</T>
                )}
              </Label>
              <SecretSourceInput
                id="usage-source-key"
                aria-label={
                  isBuiltInAdapter
                    ? gt`API token (optional)`
                    : http
                      ? gt`Bearer token (optional)`
                      : gt`Management key`
                }
                value={keyDraft}
                sources={secretSources}
                environmentId={environmentId}
                onChange={(event) => setKeyDraft(event.target.value)}
                onSecretChange={(secret) => setKeyDraft(secret ?? "")}
                onValidityChange={setKeyValid}
              />
              {isBuiltInAdapter ? (
                <p className="text-xs text-muted-foreground">
                  <T>
                    Leave blank to auto-detect local CLI or environment credentials on this machine.
                  </T>
                </p>
              ) : null}
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="usage-source-label">
                <T>Label (optional)</T>
              </Label>
              <Input
                id="usage-source-label"
                placeholder={gt`Defaults to the hub's host name`}
                value={label}
                onChange={(event) => setLabel(event.target.value)}
              />
            </div>
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button
            variant="outline"
            onClick={() => {
              reset();
              onOpenChange(false);
            }}
          >
            <T>Cancel</T>
          </Button>
          <Button type="submit" form={formId} disabled={!canSave}>
            {http ? <T>Add source</T> : <T>Add hub</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
