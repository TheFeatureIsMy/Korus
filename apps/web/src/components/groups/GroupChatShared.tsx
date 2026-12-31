import {
  type GroupApprovalDecision,
  type GroupBridgeStatus,
  type GroupLiveProgress,
  type GroupMessage,
  type GroupParticipantKind,
  type GroupParticipantRuntimeMode,
  type GroupPendingApproval,
} from "@t3tools/contracts";
import { buildGroupInviteUrl } from "@t3tools/shared/groupInviteUrl";
import { T, useGT, Var } from "gt-react";
import {
  BotIcon,
  CheckIcon,
  FileDiffIcon,
  InfoIcon,
  LaptopIcon,
  SendIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { type KeyboardEvent, useRef, useState } from "react";

import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";

export interface GroupParticipantDisplay {
  readonly handle: string;
  readonly label: string;
  readonly kind: GroupParticipantKind;
  readonly model: string;
  readonly rolePrompt: string;
  readonly runtimeMode: GroupParticipantRuntimeMode;
  readonly ownerHandle?: string | undefined;
  readonly ownerLabel?: string | undefined;
  readonly bridgeStatus?: GroupBridgeStatus | undefined;
}

export interface GroupMemberDisplay {
  readonly memberId: string;
  readonly handle: string;
  readonly label: string;
  readonly role: "owner" | "member";
}

interface MentionOption {
  readonly handle: string;
  readonly label: string;
  readonly subtitle: string;
  readonly kind: "agent" | "remote-agent" | "human" | "broadcast";
  readonly online?: boolean;
}

const AVATAR_TONES = [
  "bg-blue-500/15 text-blue-600 dark:text-blue-300 border-blue-500/30",
  "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border-emerald-500/30",
  "bg-violet-500/15 text-violet-600 dark:text-violet-300 border-violet-500/30",
  "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30",
  "bg-rose-500/15 text-rose-600 dark:text-rose-300 border-rose-500/30",
  "bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30",
] as const;

function hashTone(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return AVATAR_TONES[Math.abs(hash) % AVATAR_TONES.length]!;
}

function initials(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return "?";
  const parts = trimmed.split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
}

function formatMessageTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export { buildGroupInviteUrl };

export function buildBridgeCliCommand(input: {
  readonly inviteUrl: string;
  readonly handle: string;
  readonly executor?: "claude" | "codex" | "shell" | "echo";
  readonly approval?: boolean;
}): string {
  const safeHandle = input.handle.trim() || "my-local";
  const executorFlag =
    input.executor && input.executor !== "claude" ? ` --executor ${input.executor}` : "";
  const approvalFlag = input.approval === false ? "" : " --approval";
  return `korus group-agent join "${input.inviteUrl}" --handle ${safeHandle} --cwd .${executorFlag}${approvalFlag}`;
}

export function GroupParticipantPill({
  participant,
  busy,
  onClick,
}: {
  readonly participant: GroupParticipantDisplay;
  readonly busy: boolean;
  readonly onClick?: () => void;
}) {
  const isRemote = participant.kind === "remote-bridge";
  const isOnline = !isRemote || participant.bridgeStatus === "online";

  const content = (
    <span className="inline-flex items-center gap-1.5">
      <span
        className={`size-1.5 rounded-full ${isOnline ? "bg-success" : "bg-muted-foreground/40"}`}
      />
      {isRemote ? (
        <LaptopIcon className="size-3 shrink-0 text-muted-foreground" />
      ) : (
        <BotIcon className="size-3 shrink-0 text-muted-foreground" />
      )}
      <span className="font-medium">@{participant.handle}</span>
      {isRemote && participant.ownerLabel ? (
        <span className="text-muted-foreground">· {participant.ownerLabel}</span>
      ) : (
        <span className="text-muted-foreground">· {participant.model}</span>
      )}
      {busy ? <Spinner size="sm" className="size-2.5" /> : null}
    </span>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="inline-flex items-center rounded-md border border-border bg-secondary/50 px-2 py-0.5 text-xs text-foreground transition-colors hover:bg-secondary"
      >
        {content}
      </button>
    );
  }

  return (
    <Badge size="sm" variant="secondary">
      {content}
    </Badge>
  );
}

export function GroupMessageList({
  messages,
  participants,
  busyHandles,
  liveProgress = [],
  pendingApprovals = [],
  currentMemberHandle,
  currentMemberId,
  decidingApprovalId,
  onDecideApproval,
  requireExplicitMention,
}: {
  readonly messages: ReadonlyArray<GroupMessage>;
  readonly participants: ReadonlyArray<GroupParticipantDisplay>;
  readonly busyHandles: ReadonlyArray<string>;
  readonly liveProgress?: ReadonlyArray<GroupLiveProgress>;
  readonly pendingApprovals?: ReadonlyArray<GroupPendingApproval>;
  readonly currentMemberHandle?: string;
  readonly currentMemberId?: string;
  readonly decidingApprovalId?: string | null;
  readonly onDecideApproval?: (approvalId: string, decision: GroupApprovalDecision) => void;
  readonly requireExplicitMention: boolean;
}) {
  const gt = useGT();
  const participantByHandle = new Map(
    participants.map((p) => [p.handle.toLowerCase(), p] as const),
  );

  if (messages.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 py-12 text-center">
        <div className="flex size-10 items-center justify-center rounded-full border border-border bg-muted/40">
          <UsersIcon className="size-5 text-muted-foreground" />
        </div>
        <p className="max-w-md text-sm text-muted-foreground">
          {requireExplicitMention ? (
            <T>
              Chat freely with teammates here. Mention an agent with @handle whenever you want it to
              run a task.
            </T>
          ) : (
            <T>
              Type a message and mention @handle (or send directly to the lead agent) to start
              collaborating.
            </T>
          )}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {messages.map((message) => {
        if (message.senderKind === "system") {
          return (
            <div key={message.id} className="flex justify-center py-0.5">
              <div className="inline-flex max-w-xl items-center gap-2 rounded-full border border-border/70 bg-muted/40 px-3 py-1 text-xs text-muted-foreground">
                <InfoIcon className="size-3 shrink-0" />
                <span className="break-words">{message.text}</span>
              </div>
            </div>
          );
        }

        const isAgent = message.senderKind === "agent";
        const isCurrentUser =
          !isAgent &&
          currentMemberHandle !== undefined &&
          message.senderHandle.toLowerCase() === currentMemberHandle.toLowerCase();
        const participant = isAgent
          ? participantByHandle.get(message.senderHandle.toLowerCase())
          : undefined;
        const isRemoteAgent = participant?.kind === "remote-bridge";
        const tone = hashTone(message.senderHandle);

        return (
          <div
            key={message.id}
            className={`flex min-w-0 gap-3 rounded-xl border px-3.5 py-3 text-sm ${
              isAgent
                ? "border-border bg-card"
                : isCurrentUser
                  ? "border-primary/30 bg-primary/5"
                  : "border-border/80 bg-muted/20"
            }`}
          >
            <div
              className={`mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border text-2xs font-semibold ${tone}`}
              aria-hidden
            >
              {isAgent ? (
                isRemoteAgent ? (
                  <LaptopIcon className="size-3.5" />
                ) : (
                  <BotIcon className="size-3.5" />
                )
              ) : (
                initials(message.senderLabel)
              )}
            </div>
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <span className="font-semibold text-foreground">{message.senderLabel}</span>
                <span>@{message.senderHandle}</span>
                {isAgent ? (
                  <Badge size="sm" variant="secondary">
                    {isRemoteAgent
                      ? gt`${{ owner: participant?.ownerLabel ?? "Member" }} local`
                      : gt`Host agent`}
                  </Badge>
                ) : null}
                {message.mentions.length > 0 ? (
                  <Badge size="sm" variant="outline">
                    <Var>{`-> @${message.mentions.join(", @")}`}</Var>
                  </Badge>
                ) : null}
                {message.humanMentions.length > 0 ? (
                  <Badge size="sm" variant="outline">
                    <Var>{`cc @${message.humanMentions.join(", @")}`}</Var>
                  </Badge>
                ) : null}
                {message.hopDepth > 0 ? (
                  <span className="text-3xs">
                    <T>
                      hop <Var>{message.hopDepth}</Var>
                    </T>
                  </span>
                ) : null}
                <span className="ml-auto text-3xs tabular-nums">
                  {formatMessageTime(message.createdAt)}
                </span>
              </div>
              {isAgent ? (
                <div className="min-w-0 overflow-x-auto text-sm text-foreground">
                  <ChatMarkdown text={message.text} cwd={undefined} />
                </div>
              ) : (
                <div className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-foreground">
                  {message.text}
                </div>
              )}
              {message.diffSummary ? (
                <details className="rounded-lg border border-border/70 bg-muted/30 px-2.5 py-1.5 text-xs">
                  <summary className="flex cursor-pointer list-none items-center gap-2 font-medium text-foreground">
                    <FileDiffIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span>{gt`${{ files: message.diffSummary.filesChanged }} files changed`}</span>
                    <span className="font-mono text-2xs text-success">
                      +{message.diffSummary.insertions}
                    </span>
                    <span className="font-mono text-2xs text-destructive">
                      -{message.diffSummary.deletions}
                    </span>
                  </summary>
                  {message.diffSummary.files.length > 0 ? (
                    <ul className="mt-1.5 space-y-0.5 border-t border-border/60 pt-1.5 font-mono text-2xs text-muted-foreground">
                      {message.diffSummary.files.map((file) => (
                        <li key={file} className="truncate">
                          {file}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </details>
              ) : null}
            </div>
          </div>
        );
      })}

      {pendingApprovals.map((approval) => {
        const isOwner =
          currentMemberId !== undefined &&
          currentMemberId === approval.ownerMemberId &&
          onDecideApproval !== undefined;
        const deciding = decidingApprovalId === approval.approvalId;
        return (
          <div
            key={approval.approvalId}
            className="space-y-2 rounded-xl border border-warning/40 bg-warning/5 px-3.5 py-3 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                <ShieldAlertIcon className="size-3.5 shrink-0 text-warning" />
                <span>@{approval.participantHandle}</span>
                <Badge size="sm" variant="outline">
                  <T>Approval required</T>
                </Badge>
              </div>
              {isOwner ? (
                <div className="flex items-center gap-1.5">
                  <Button
                    size="xs"
                    disabled={deciding}
                    onClick={() => onDecideApproval(approval.approvalId, "accept")}
                  >
                    <CheckIcon className="size-3" />
                    <T>Approve</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="destructive-outline"
                    disabled={deciding}
                    onClick={() => onDecideApproval(approval.approvalId, "decline")}
                  >
                    <XIcon className="size-3" />
                    <T>Decline</T>
                  </Button>
                </div>
              ) : (
                <Badge size="sm" variant="secondary">
                  <T>Waiting for agent owner</T>
                </Badge>
              )}
            </div>
            <p className="font-medium text-foreground">{approval.title}</p>
            {approval.detail ? (
              <p className="whitespace-pre-wrap break-words text-muted-foreground">
                {approval.detail}
              </p>
            ) : null}
          </div>
        );
      })}

      {liveProgress.map((item) => (
        <div
          key={item.dispatchId}
          className="space-y-1.5 rounded-xl border border-border/80 bg-muted/20 px-3.5 py-2.5 text-xs"
        >
          <div className="flex items-center gap-2 text-muted-foreground">
            <Spinner size="sm" className="size-3" />
            <span className="font-semibold text-foreground">@{item.handle}</span>
            {item.activity ? (
              <Badge size="sm" variant="outline">
                {item.activity}
              </Badge>
            ) : null}
          </div>
          {item.text ? (
            <div className="line-clamp-6 whitespace-pre-wrap break-words text-foreground/90">
              {item.text}
            </div>
          ) : null}
        </div>
      ))}

      {busyHandles.length > 0 ? (
        <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          <Spinner size="sm" className="size-3.5" />
          <span>{gt`${{ agents: busyHandles.map((h) => `@${h}`).join(", ") }} working...`}</span>
        </div>
      ) : null}
    </div>
  );
}

function findActiveMentionQuery(
  text: string,
  cursor: number,
): { readonly start: number; readonly query: string } | null {
  const before = text.slice(0, cursor);
  const match = /(?:^|[\s(])@([a-z0-9_-]*)$/i.exec(before);
  if (!match) return null;
  const query = match[1] ?? "";
  const atPos = before.lastIndexOf("@");
  if (atPos < 0) return null;
  return { start: atPos, query: query.toLowerCase() };
}

export function GroupMentionComposer({
  value,
  onChange,
  onSend,
  sending,
  participants,
  members,
  currentMemberHandle,
  requireExplicitMention,
}: {
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly onSend: () => void;
  readonly sending: boolean;
  readonly participants: ReadonlyArray<GroupParticipantDisplay>;
  readonly members: ReadonlyArray<GroupMemberDisplay>;
  readonly currentMemberHandle?: string;
  readonly requireExplicitMention: boolean;
}) {
  const gt = useGT();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [cursorPos, setCursorPos] = useState(0);
  const [selectedIndex, setSelectedIndex] = useState(0);

  const mentionMatch = findActiveMentionQuery(value, cursorPos);

  const allOptions: ReadonlyArray<MentionOption> = [
    ...participants.map((p) => ({
      handle: p.handle,
      label: p.label,
      subtitle:
        p.kind === "remote-bridge"
          ? `${p.ownerLabel ?? p.ownerHandle ?? "Member"} · ${p.bridgeStatus === "online" ? "online" : "offline"}`
          : p.model,
      kind: p.kind === "remote-bridge" ? ("remote-agent" as const) : ("agent" as const),
      online: p.kind !== "remote-bridge" || p.bridgeStatus === "online",
    })),
    ...members
      .filter((m) => m.handle.toLowerCase() !== currentMemberHandle?.toLowerCase())
      .map((m) => ({
        handle: m.handle,
        label: m.label,
        subtitle: m.role === "owner" ? gt`Host` : gt`Member`,
        kind: "human" as const,
      })),
    ...(participants.length > 1
      ? [
          {
            handle: "all",
            label: gt`All agents`,
            subtitle: gt`${{ count: participants.length }} agents`,
            kind: "broadcast" as const,
          },
        ]
      : []),
  ];

  const filteredOptions = mentionMatch
    ? allOptions.filter(
        (opt) =>
          opt.handle.toLowerCase().includes(mentionMatch.query) ||
          opt.label.toLowerCase().includes(mentionMatch.query),
      )
    : [];

  const clampedIndex =
    filteredOptions.length === 0 ? 0 : Math.min(selectedIndex, filteredOptions.length - 1);

  const insertMention = (handle: string) => {
    if (mentionMatch) {
      const nextValue = `${value.slice(0, mentionMatch.start)}@${handle} ${value.slice(cursorPos)}`;
      const nextCursor = mentionMatch.start + handle.length + 2;
      onChange(nextValue);
      setCursorPos(nextCursor);
      setSelectedIndex(0);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCursor, nextCursor);
        }
      });
      return;
    }
    const prefix = value && !/\s$/.test(value) ? `${value} ` : value;
    const nextValue = `${prefix}@${handle} `;
    onChange(nextValue);
    setCursorPos(nextValue.length);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextValue.length, nextValue.length);
      }
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (filteredOptions.length > 0 && mentionMatch) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setSelectedIndex((prev) => (prev + 1) % filteredOptions.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setSelectedIndex((prev) => (prev - 1 + filteredOptions.length) % filteredOptions.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const chosen = filteredOptions[clampedIndex];
        if (chosen) insertMention(chosen.handle);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setCursorPos(0);
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (!sending && value.trim()) onSend();
    }
  };

  return (
    <div className="relative border-t border-border bg-background/95 p-3">
      {mentionMatch && filteredOptions.length > 0 ? (
        <div
          role="listbox"
          aria-label={gt`Mention suggestions`}
          className="absolute inset-x-3 bottom-full z-20 mb-2 max-h-56 overflow-y-auto rounded-xl border border-border bg-popover p-1 shadow-lg"
        >
          {filteredOptions.map((opt, idx) => (
            <button
              key={`${opt.kind}:${opt.handle}`}
              type="button"
              role="option"
              aria-selected={idx === clampedIndex}
              onMouseDown={(event) => {
                event.preventDefault();
                insertMention(opt.handle);
              }}
              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                idx === clampedIndex ? "bg-accent text-foreground" : "hover:bg-muted/60"
              }`}
            >
              <span className="flex min-w-0 items-center gap-2">
                {opt.kind === "remote-agent" ? (
                  <LaptopIcon className="size-3.5 shrink-0 text-muted-foreground" />
                ) : opt.kind === "agent" ? (
                  <BotIcon className="size-3.5 shrink-0 text-muted-foreground" />
                ) : (
                  <UsersIcon className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                <span className="truncate font-medium">@{opt.handle}</span>
                <span className="truncate text-muted-foreground">{opt.label}</span>
              </span>
              <span className="shrink-0 text-2xs text-muted-foreground">{opt.subtitle}</span>
            </button>
          ))}
        </div>
      ) : null}

      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        {participants.map((p) => (
          <GroupParticipantPill
            key={p.handle}
            participant={p}
            busy={false}
            onClick={() => insertMention(p.handle)}
          />
        ))}
        {participants.length > 1 ? (
          <button
            type="button"
            onClick={() => insertMention("all")}
            className="rounded-md border border-border bg-muted/40 px-2 py-0.5 text-xs text-foreground hover:bg-muted"
          >
            @all
          </button>
        ) : null}
        <span className="ml-auto hidden items-center gap-1 text-2xs text-muted-foreground sm:inline-flex">
          <ShieldCheckIcon className="size-3" />
          {requireExplicitMention ? (
            <T>Plain chat stays human · @agent to run</T>
          ) : (
            <T>Unmentioned messages go to lead agent</T>
          )}
        </span>
      </div>

      <div className="flex gap-2">
        <Textarea
          ref={textareaRef}
          rows={2}
          value={value}
          placeholder={
            requireExplicitMention
              ? gt`Chat with the team, or type @ to mention an agent...`
              : gt`Message the group (type @ to mention an agent or member)...`
          }
          onChange={(event) => {
            onChange(event.currentTarget.value);
            setCursorPos(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
            setSelectedIndex(0);
          }}
          onClick={(event) => {
            setCursorPos(event.currentTarget.selectionStart ?? value.length);
          }}
          onKeyUp={(event) => {
            setCursorPos(event.currentTarget.selectionStart ?? value.length);
          }}
          onKeyDown={handleKeyDown}
        />
        <Button disabled={sending || !value.trim()} aria-label={gt`Send message`} onClick={onSend}>
          {sending ? <Spinner size="sm" /> : <SendIcon className="size-4" />}
        </Button>
      </div>
    </div>
  );
}
