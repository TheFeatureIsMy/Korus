import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type MemoryEntry,
  type MemoryKind,
  type MemoryScope,
  type MemorySearchResult,
} from "@t3tools/contracts";
import { PlusIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";

const MEMORY_KINDS: ReadonlyArray<{ readonly value: MemoryKind; readonly label: string | Msg }> = [
  { value: "knowledge", label: msg("Knowledge") },
  { value: "preference", label: msg("Preference") },
  { value: "decision", label: msg("Decision") },
  { value: "runbook", label: msg("Runbook") },
  { value: "snippet", label: msg("Snippet") },
];

export function MemorySettingsPanel() {
  const gt = useGT();
  const { environment } = useSettingsScope();
  if (environment === null) {
    return (
      <SettingsPageContainer>
        <SettingsSection id="memory-knowledge" title={gt`Memory & Knowledge Base`}>
          {null}
        </SettingsSection>
      </SettingsPageContainer>
    );
  }
  return (
    <MemorySections key={environment.environmentId} environmentId={environment.environmentId} />
  );
}

function MemorySections({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);

  const statusQuery = useEnvironmentQuery(
    serverEnvironment.memoryStatus({ environmentId, input: {} }),
  );
  const entriesQuery = useEnvironmentQuery(
    serverEnvironment.memoryEntries({ environmentId, input: {} }),
  );
  const runSearch = useAtomCommand(serverEnvironment.memorySearch);
  const runUpsert = useAtomCommand(serverEnvironment.memoryUpsert);
  const runDelete = useAtomCommand(serverEnvironment.memoryDelete);
  const registerCodebaseMemory = useAtomCommand(serverEnvironment.memoryRegisterCodebaseMemory);

  const [queryText, setQueryText] = useState("");
  const [searchResults, setSearchResults] = useState<ReadonlyArray<MemorySearchResult> | null>(
    null,
  );
  const [isComposerOpen, setIsComposerOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [titleDraft, setTitleDraft] = useState("");
  const [kindDraft, setKindDraft] = useState<MemoryKind>("knowledge");
  const [scopeDraft, setScopeDraft] = useState<MemoryScope>("global");
  const [tagsDraft, setTagsDraft] = useState("");
  const [contentDraft, setContentDraft] = useState("");
  const [saving, setSaving] = useState(false);

  const status = statusQuery.data;
  const entries = entriesQuery.data?.entries ?? [];

  const handleSearch = async () => {
    const trimmed = queryText.trim();
    if (!trimmed) {
      setSearchResults(null);
      return;
    }
    const res = await runSearch({
      environmentId,
      input: { query: trimmed, limit: 25 },
    });
    if (res._tag === "Success") {
      setSearchResults(res.value.results);
    }
  };

  const openNewComposer = () => {
    setEditingId(undefined);
    setTitleDraft("");
    setKindDraft("knowledge");
    setScopeDraft("global");
    setTagsDraft("");
    setContentDraft("");
    setIsComposerOpen(true);
  };

  const openEditComposer = (entry: MemoryEntry) => {
    setEditingId(entry.id);
    setTitleDraft(entry.title);
    setKindDraft(entry.kind);
    setScopeDraft(entry.scope);
    setTagsDraft(entry.tags.join(", "));
    setContentDraft(entry.content);
    setIsComposerOpen(true);
  };

  const handleSave = async () => {
    const title = titleDraft.trim();
    if (!title) {
      toastManager.add({ type: "error", title: gt`Memory title is required.` });
      return;
    }
    setSaving(true);
    const tags = tagsDraft
      .split(",")
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0);
    const res = await runUpsert({
      environmentId,
      input: {
        ...(editingId ? { id: editingId as MemoryEntry["id"] } : {}),
        title,
        scope: scopeDraft,
        kind: kindDraft,
        tags,
        content: contentDraft,
      },
    });
    setSaving(false);
    if (res._tag === "Success") {
      setIsComposerOpen(false);
      setSearchResults(null);
      entriesQuery.refresh();
      statusQuery.refresh();
      toastManager.add({ type: "success", title: gt`Memory saved` });
    }
  };

  const handleDelete = async (id: MemoryEntry["id"]) => {
    const res = await runDelete({ environmentId, input: { id } });
    if (res._tag === "Success") {
      setSearchResults((prev) => prev?.filter((item) => item.entry.id !== id) ?? null);
      entriesQuery.refresh();
      statusQuery.refresh();
      toastManager.add({ type: "info", title: gt`Memory deleted` });
    }
  };

  const handleRegisterCodebaseMemory = async () => {
    const res = await registerCodebaseMemory({ environmentId, input: {} });
    if (res._tag === "Success") {
      statusQuery.refresh();
      toastManager.add({
        type: res.value.codebaseMemoryRegistered ? "success" : "info",
        title: res.value.codebaseMemoryRegistered
          ? gt`Registered codebase-memory-mcp into MCP servers`
          : gt`codebase-memory-mcp binary not found`,
      });
    }
  };

  const displayedItems: ReadonlyArray<{
    readonly entry: MemoryEntry;
    readonly snippet?: string | undefined;
  }> =
    searchResults !== null
      ? searchResults.map((result) => ({ entry: result.entry, snippet: result.snippet }))
      : entries.map((entry) => ({ entry }));

  return (
    <SettingsPageContainer>
      <SettingsSection
        {...searchableSetting("memory-knowledge")}
        title={gt`Memory & Knowledge Base`}
        headerAction={
          canWrite ? (
            <Button size="sm" variant="outline" onClick={openNewComposer}>
              <PlusIcon aria-hidden />
              <T>New memory</T>
            </Button>
          ) : null
        }
      >
        <SettingsRow
          title={gt`Shared Markdown memory store`}
          description={
            status
              ? gt`${{ count: String(status.totalEntries) }} entries stored at ${{ dir: status.memoryDir }}`
              : gt`Loading memory status...`
          }
        />

        <SettingsRow
          title={gt`Codebase Knowledge Graph (codebase-memory-mcp)`}
          description={
            status?.codebaseMemoryAvailable
              ? status.codebaseMemoryRegistered
                ? gt`Registered as an MCP server for every agent session.`
                : gt`Sidecar binary detected at ${{ path: status.codebaseMemoryBinaryPath ?? "" }}.`
              : gt`Sidecar binary not detected in .sidecars/codebase-memory-mcp or PATH.`
          }
          control={
            status ? (
              <div className="flex items-center gap-2">
                <Badge variant={status.codebaseMemoryRegistered ? "success" : "secondary"}>
                  {status.codebaseMemoryRegistered
                    ? gt`Registered`
                    : status.codebaseMemoryAvailable
                      ? gt`Available`
                      : gt`Missing`}
                </Badge>
                {canWrite && status.codebaseMemoryAvailable && !status.codebaseMemoryRegistered ? (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => void handleRegisterCodebaseMemory()}
                  >
                    <T>Register MCP</T>
                  </Button>
                ) : null}
              </div>
            ) : null
          }
        />
      </SettingsSection>

      {isComposerOpen ? (
        <SettingsSection title={editingId ? gt`Edit memory` : gt`Create memory`}>
          <SettingsRow title={gt`Details`}>
            <div className="space-y-3 pt-2">
              <div className="grid gap-3 sm:grid-cols-2">
                <Input
                  placeholder={gt`Title (e.g. Deploy Runbook)`}
                  value={titleDraft}
                  onChange={(event) => setTitleDraft(event.target.value)}
                />
                <div className="flex gap-2">
                  <Select
                    value={kindDraft}
                    onValueChange={(value) => {
                      if (value) setKindDraft(value as MemoryKind);
                    }}
                  >
                    <SelectTrigger className="flex-1">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {MEMORY_KINDS.map((kind) => (
                        <SelectItem key={kind.value} value={kind.value}>
                          {m(kind.label)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                  <Select
                    value={scopeDraft}
                    onValueChange={(value) => {
                      if (value === "global" || value === "project") setScopeDraft(value);
                    }}
                  >
                    <SelectTrigger className="w-32">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="global">
                        <T>Global</T>
                      </SelectItem>
                      <SelectItem value="project">
                        <T>Project</T>
                      </SelectItem>
                    </SelectPopup>
                  </Select>
                </div>
              </div>
              <Input
                placeholder={gt`Comma-separated tags (e.g. architecture, auth)`}
                value={tagsDraft}
                onChange={(event) => setTagsDraft(event.target.value)}
              />
              <Textarea
                rows={6}
                placeholder={gt`Markdown content shared across Claude, Codex, Qoder, and Grok sessions...`}
                value={contentDraft}
                onChange={(event) => setContentDraft(event.target.value)}
              />
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={() => setIsComposerOpen(false)}>
                  <T>Cancel</T>
                </Button>
                <Button size="sm" disabled={saving} onClick={() => void handleSave()}>
                  <T>Save memory</T>
                </Button>
              </div>
            </div>
          </SettingsRow>
        </SettingsSection>
      ) : null}

      <SettingsSection title={gt`Stored memories`}>
        <SettingsRow title={gt`Search`}>
          <div className="flex gap-2 pt-2">
            <Input
              placeholder={gt`Search titles, tags, and Markdown notes...`}
              value={queryText}
              onChange={(event) => setQueryText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  void handleSearch();
                }
              }}
            />
            <Button size="sm" variant="outline" onClick={() => void handleSearch()}>
              <SearchIcon className="size-3.5" aria-hidden />
              <T>Search</T>
            </Button>
            {searchResults !== null ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setQueryText("");
                  setSearchResults(null);
                }}
              >
                <T>Clear</T>
              </Button>
            ) : null}
          </div>
        </SettingsRow>

        {displayedItems.length === 0 ? (
          <SettingsRow
            title={searchResults !== null ? gt`No matching memories.` : gt`No memories saved yet.`}
            description={gt`Agents can also read and write memories via the built-in t3_memory_* MCP tools.`}
          />
        ) : (
          displayedItems.map(({ entry, snippet }) => (
            <SettingsRow
              key={entry.id}
              title={
                <span className="inline-flex flex-wrap items-center gap-2">
                  <span>{entry.title}</span>
                  <Badge size="sm" variant="secondary">
                    {entry.kind}
                  </Badge>
                  <Badge size="sm" variant="outline">
                    {entry.scope}
                  </Badge>
                </span>
              }
              description={
                <span className="block space-y-1">
                  <span className="line-clamp-2 block text-muted-foreground">
                    {snippet ?? entry.content}
                  </span>
                  {entry.tags.length > 0 ? (
                    <span className="block font-mono text-2xs text-muted-foreground">
                      {entry.tags.map((tag) => `#${tag}`).join(" ")}
                    </span>
                  ) : null}
                </span>
              }
              control={
                canWrite ? (
                  <div className="flex items-center gap-1">
                    <Button size="xs" variant="ghost" onClick={() => openEditComposer(entry)}>
                      <T>Edit</T>
                    </Button>
                    <Button size="xs" variant="ghost" onClick={() => void handleDelete(entry.id)}>
                      <Trash2Icon className="size-3.5" aria-hidden />
                    </Button>
                  </div>
                ) : null
              }
            />
          ))
        )}
      </SettingsSection>
    </SettingsPageContainer>
  );
}
