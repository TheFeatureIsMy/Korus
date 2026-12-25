import type { EnvironmentId, LocalDiscoveredAiTool } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { AppWindowIcon, CheckIcon, CopyIcon, LaptopIcon, TerminalIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SpotlightCard } from "../reactbits/SpotlightCard";

function ToolKindIcon({ kind }: { readonly kind: LocalDiscoveredAiTool["kind"] }) {
  if (kind === "desktop_chat_app") {
    return <AppWindowIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
  }
  if (kind === "standalone_cli") {
    return <TerminalIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
  }
  return <LaptopIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
}

export function LocalAiDiscoveryCard({
  environmentId,
  onBrowseAcp,
}: {
  readonly environmentId: EnvironmentId;
  readonly onBrowseAcp?: (() => void) | undefined;
}) {
  const gt = useGT();
  const previewAtom = serverEnvironment.toolsSyncPreview
    ? serverEnvironment.toolsSyncPreview({ environmentId, input: {} })
    : null;
  const previewQuery = useEnvironmentQuery(previewAtom);
  const discovered = previewQuery.data?.localDiscoveredTools ?? [];
  const syncTargetCount = previewQuery.data?.targets?.length ?? 0;
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const copyToolPath = (tool: LocalDiscoveredAiTool) => {
    void navigator.clipboard?.writeText(tool.path);
    setCopiedId(tool.id);
    setTimeout(() => {
      setCopiedId((current) => (current === tool.id ? null : current));
    }, 1500);
  };

  if (discovered.length === 0) {
    return null;
  }

  return (
    <div className="mt-4 rounded-xl border border-border/70 bg-muted/20 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-medium text-foreground">
          <T>Detected AI apps & standalone CLIs on this machine</T>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {syncTargetCount > 0 ? (
            <Button size="xs" variant="ghost" render={<Link to="/settings/tools" />}>
              <T>Sync tools</T>
            </Button>
          ) : null}
          {onBrowseAcp ? (
            <Button size="xs" variant="outline" onClick={onBrowseAcp}>
              <T>Browse ACP Registry (Gemini CLI)</T>
            </Button>
          ) : (
            <Button size="xs" variant="outline" render={<Link to="/settings/providers" />}>
              <T>Provider settings</T>
            </Button>
          )}
        </div>
      </div>

      <div className="mt-2.5 space-y-2">
        {discovered.map((tool) => (
          <SpotlightCard
            key={tool.id}
            className="rounded-lg border border-border/60 bg-background/75 px-3 py-2 text-xs transition-colors hover:border-border"
          >
            <div className="flex flex-wrap items-center gap-2">
              <ToolKindIcon kind={tool.kind} />
              <span className="font-medium text-foreground">{tool.name}</span>
              {tool.version ? (
                <Badge size="sm" variant="secondary">
                  {`v${tool.version}`}
                </Badge>
              ) : null}
              <Badge size="sm" variant={tool.acpCapable ? "success" : "warning"}>
                {tool.kind === "desktop_chat_app"
                  ? gt`Desktop Chat App (no ACP)`
                  : tool.kind === "standalone_cli"
                    ? gt`Standalone CLI`
                    : gt`IDE Workspace`}
              </Badge>
              <span className="ml-auto truncate font-mono text-2xs text-muted-foreground">
                {tool.path}
              </span>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Copy path`}
                onClick={() => copyToolPath(tool)}
              >
                {copiedId === tool.id ? (
                  <CheckIcon className="size-3 text-success" aria-hidden />
                ) : (
                  <CopyIcon className="size-3" aria-hidden />
                )}
              </Button>
            </div>
            <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
              <p className="leading-relaxed text-muted-foreground">{tool.detail}</p>
              {tool.acpCapable || tool.kind === "desktop_chat_app" ? (
                onBrowseAcp ? (
                  <Button size="xs" variant="ghost" onClick={onBrowseAcp}>
                    <T>Connect via ACP</T>
                  </Button>
                ) : (
                  <Button size="xs" variant="ghost" render={<Link to="/settings/providers" />}>
                    <T>Configure</T>
                  </Button>
                )
              ) : null}
            </div>
          </SpotlightCard>
        ))}
      </div>
    </div>
  );
}
