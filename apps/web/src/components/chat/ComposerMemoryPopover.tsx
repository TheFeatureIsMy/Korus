import { AuthSettingsWriteScope, type EnvironmentId, type MemoryEntry } from "@t3tools/contracts";
import { BrainIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { T, useGT } from "gt-react";
import { memo, useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";
import { ComposerControl } from "./ComposerControl";
import { useComposerMenuProps } from "./composerEventScope";

export const ComposerMemoryPopover = memo(function ComposerMemoryPopover({
  environmentId,
  size = "sm",
  disabled = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly size?: "sm" | "xs" | undefined;
  readonly disabled?: boolean | undefined;
}) {
  const gt = useGT();
  const composerMenuProps = useComposerMenuProps();
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const [open, setOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [newMemoryTitle, setNewMemoryTitle] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const entriesQuery = useEnvironmentQuery(
    serverEnvironment.memoryEntries({ environmentId, input: {} }),
  );
  const runUpsert = useAtomCommand(serverEnvironment.memoryUpsert);
  const runDelete = useAtomCommand(serverEnvironment.memoryDelete);

  const entries = entriesQuery.data?.entries ?? [];
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const visibleEntries = normalizedQuery
    ? entries.filter(
        (entry) =>
          entry.title.toLowerCase().includes(normalizedQuery) ||
          entry.content.toLowerCase().includes(normalizedQuery),
      )
    : entries;

  const handleQuickAdd = async () => {
    const title = newMemoryTitle.trim();
    if (!title || busyId !== null) return;
    setBusyId("create");
    const result = await runUpsert({
      environmentId,
      input: {
        title,
        scope: "global",
        kind: "knowledge",
        tags: [],
        content: title,
      },
    });
    setBusyId(null);
    if (result._tag === "Success") {
      setNewMemoryTitle("");
      entriesQuery.refresh();
      toastManager.add({ type: "success", title: gt`Memory saved` });
    } else {
      toastManager.add({ type: "error", title: gt`Could not save memory` });
    }
  };

  const handleDelete = async (id: MemoryEntry["id"]) => {
    if (busyId !== null) return;
    setBusyId(String(id));
    const result = await runDelete({ environmentId, input: { id } });
    setBusyId(null);
    if (result._tag === "Success") {
      entriesQuery.refresh();
    } else {
      toastManager.add({ type: "error", title: gt`Could not remove memory` });
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <ComposerControl
            size={size}
            aria-label={gt`Workspace memory`}
            disabled={disabled}
            className="gap-1.5"
          />
        }
      >
        <BrainIcon className="size-3.5" aria-hidden />
        {entries.length > 0 ? (
          <span className="font-mono text-2xs tabular-nums text-muted-foreground">
            {entries.length}
          </span>
        ) : null}
      </PopoverTrigger>
      <PopoverPopup align="start" side="top" width="md" {...composerMenuProps}>
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-foreground">
              <T>Workspace memory</T>
            </span>
            <Badge variant="outline" size="sm">
              {gt`${{ count: String(entries.length) }} saved`}
            </Badge>
          </div>

          <Input
            size="sm"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder={gt`Filter memories...`}
            aria-label={gt`Filter memories`}
          />

          {canWrite ? (
            <div className="flex items-center gap-1.5">
              <Input
                size="sm"
                value={newMemoryTitle}
                onChange={(event) => setNewMemoryTitle(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void handleQuickAdd();
                  }
                }}
                placeholder={gt`Add a persistent note (Enter)...`}
                aria-label={gt`New memory`}
              />
              <Button
                size="icon-sm"
                variant="outline"
                aria-label={gt`Save memory`}
                disabled={busyId !== null || newMemoryTitle.trim().length === 0}
                onClick={() => void handleQuickAdd()}
              >
                <PlusIcon className="size-3.5" aria-hidden />
              </Button>
            </div>
          ) : null}

          <div className="max-h-52 space-y-1.5 overflow-y-auto pr-0.5">
            {visibleEntries.length === 0 ? (
              <p className="py-3 text-center text-xs text-muted-foreground">
                {entries.length === 0 ? (
                  <T>No workspace memories yet.</T>
                ) : (
                  <T>No matching memories.</T>
                )}
              </p>
            ) : (
              visibleEntries.slice(0, 20).map((entry) => (
                <div
                  key={entry.id}
                  className="flex items-start justify-between gap-2 rounded-lg border border-border/65 bg-card/70 px-2.5 py-2 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-foreground">{entry.title}</div>
                    {entry.content && entry.content !== entry.title ? (
                      <div className="line-clamp-2 text-2xs text-muted-foreground">
                        {entry.content}
                      </div>
                    ) : null}
                  </div>
                  {canWrite ? (
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Delete memory`}
                      disabled={busyId !== null}
                      onClick={() => void handleDelete(entry.id)}
                    >
                      <Trash2Icon className="size-3 text-muted-foreground" aria-hidden />
                    </Button>
                  ) : null}
                </div>
              ))
            )}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
});
