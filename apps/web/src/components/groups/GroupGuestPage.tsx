import {
  GROUP_GUEST_INVITE_PARAM,
  GROUP_GUEST_ROUTE_PREFIX,
  type GroupApprovalDecision,
  type GroupGuestStreamEvent,
  type GroupGuestView,
  type GroupHumanMember,
  type GroupLiveProgress,
} from "@t3tools/contracts";
import { normalizeGroupHandleInput } from "@t3tools/shared/groupInviteUrl";
import { T, useGT, Var } from "gt-react";
import {
  CheckIcon,
  CopyIcon,
  LaptopIcon,
  LogOutIcon,
  ShieldAlertIcon,
  TerminalIcon,
  UsersIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { Badge } from "../ui/badge";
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
import { Spinner } from "../ui/spinner";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";
import {
  buildBridgeCliCommand,
  GroupMentionComposer,
  GroupMessageList,
  GroupParticipantPill,
} from "./GroupChatShared";

interface ParsedGuestLink {
  readonly inviteId: string;
  readonly token: string;
  readonly fullInviteUrl: string;
}

function guestInviteSessionKey(inviteId: string): string {
  return `korus.groupGuestInviteUrl.${inviteId}`;
}

function readGuestLinkFromWindow(): ParsedGuestLink {
  const url = new URL(window.location.href);
  const inviteId = url.searchParams.get(GROUP_GUEST_INVITE_PARAM)?.trim() ?? "";
  const hashParams = new URLSearchParams(url.hash.startsWith("#") ? url.hash.slice(1) : url.hash);
  let token = hashParams.get("token")?.trim() || url.searchParams.get("token")?.trim() || "";
  let fullInviteUrl = url.toString();
  if (inviteId && !token) {
    try {
      const storedUrl = window.sessionStorage.getItem(guestInviteSessionKey(inviteId));
      if (storedUrl) {
        const parsedStored = new URL(storedUrl);
        const storedHash = new URLSearchParams(
          parsedStored.hash.startsWith("#") ? parsedStored.hash.slice(1) : parsedStored.hash,
        );
        const storedToken = storedHash.get("token")?.trim() ?? "";
        if (storedToken) {
          token = storedToken;
          fullInviteUrl = storedUrl;
        }
      }
    } catch {}
  }
  return {
    inviteId,
    token,
    fullInviteUrl,
  };
}

function stripTokenFromAddressBar(): void {
  const url = new URL(window.location.href);
  url.hash = "";
  url.searchParams.delete("token");
  window.history.replaceState(null, "", url.toString());
}

async function requestGuestLeave(inviteId: string): Promise<void> {
  try {
    await fetch(
      `${GROUP_GUEST_ROUTE_PREFIX}/leave?${new URLSearchParams([[GROUP_GUEST_INVITE_PARAM, inviteId]]).toString()}`,
      { method: "POST" },
    );
  } catch {}
}

async function requestGuestApprovalDecision(
  inviteId: string,
  approvalId: string,
  decision: GroupApprovalDecision,
): Promise<boolean> {
  try {
    const res = await fetch(
      `${GROUP_GUEST_ROUTE_PREFIX}/approvals/${encodeURIComponent(approvalId)}/decide?${new URLSearchParams([[GROUP_GUEST_INVITE_PARAM, inviteId]]).toString()}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision }),
      },
    );
    return res.ok;
  } catch {
    return false;
  }
}

export function GroupGuestPage() {
  const gt = useGT();
  const [link] = useState<ParsedGuestLink>(readGuestLinkFromWindow);
  const [phase, setPhase] = useState<"checking" | "join" | "connected" | "revoked">(() =>
    link.inviteId ? "checking" : "revoked",
  );
  const [revokedReason, setRevokedReason] = useState<string>(() =>
    link.inviteId ? "" : "This group invite link is missing its invite ID.",
  );
  const [group, setGroup] = useState<GroupGuestView | null>(null);
  const [liveProgressByHandle, setLiveProgressByHandle] = useState<
    ReadonlyMap<string, GroupLiveProgress>
  >(() => new Map());
  const [decidingApprovalId, setDecidingApprovalId] = useState<string | null>(null);
  const [member, setMember] = useState<GroupHumanMember | null>(null);
  const [allowAgentBridge, setAllowAgentBridge] = useState(false);
  const [streamConnected, setStreamConnected] = useState(false);

  const [displayName, setDisplayName] = useState("");
  const [handleDraft, setHandleDraft] = useState("");
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  const [messageDraft, setMessageDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const [bridgeModalOpen, setBridgeModalOpen] = useState(false);
  const [bridgeExecutor, setBridgeExecutor] = useState<"claude" | "codex" | "shell" | "echo">(
    "claude",
  );
  const [bridgeHandle, setBridgeHandle] = useState("");
  const [copiedCmd, setCopiedCmd] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const joinedInSessionRef = useRef(false);

  const { copyToClipboard } = useCopyToClipboard({
    onCopy: () => {
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 1600);
    },
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep browser tab titled after the shared group
  useEffect(() => {
    if (group?.title) {
      document.title = `${group.title} · Korus Group`;
    }
  }, [group?.title]);

  const isStreamActive = phase === "checking" || phase === "connected";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- connect SSE stream for an active single-group guest cookie
  useEffect(() => {
    if (!link.inviteId || !isStreamActive) return;
    const streamUrl = `${GROUP_GUEST_ROUTE_PREFIX}/stream?${new URLSearchParams([[GROUP_GUEST_INVITE_PARAM, link.inviteId]]).toString()}`;
    const source = new EventSource(streamUrl);
    let receivedSnapshot = joinedInSessionRef.current;

    source.onopen = () => {
      setStreamConnected(true);
    };

    source.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data) as GroupGuestStreamEvent;
        if (parsed.type === "snapshot") {
          receivedSnapshot = true;
          setGroup(parsed.group);
          setMember(parsed.member);
          setAllowAgentBridge(parsed.allowAgentBridge);
          setPhase("connected");
          setStreamConnected(true);
          return;
        }
        if (parsed.type === "updated") {
          setGroup(parsed.group);
          return;
        }
        if (parsed.type === "messageAdded") {
          if (parsed.message.senderKind === "agent") {
            setLiveProgressByHandle((prev) => {
              const key = parsed.message.senderHandle.toLowerCase();
              if (!prev.has(key)) return prev;
              const next = new Map(prev);
              next.delete(key);
              return next;
            });
          }
          setGroup((prev) => {
            if (!prev || prev.groupId !== parsed.groupId) return prev;
            if (prev.messages.some((m) => m.id === parsed.message.id)) return prev;
            return {
              ...prev,
              messages: [...prev.messages, parsed.message].slice(-200),
              updatedAt: parsed.updatedAt,
            };
          });
          return;
        }
        if (parsed.type === "agentProgress") {
          setLiveProgressByHandle((prev) =>
            new Map(prev).set(parsed.progress.handle.toLowerCase(), parsed.progress),
          );
          return;
        }
        if (parsed.type === "approvalRequested") {
          setGroup((prev) => {
            if (!prev || prev.groupId !== parsed.groupId) return prev;
            const list = prev.pendingApprovals.filter(
              (a) => a.approvalId !== parsed.approval.approvalId,
            );
            return { ...prev, pendingApprovals: [...list, parsed.approval] };
          });
          return;
        }
        if (parsed.type === "approvalResolved") {
          setGroup((prev) => {
            if (!prev || prev.groupId !== parsed.groupId) return prev;
            return {
              ...prev,
              pendingApprovals: prev.pendingApprovals.filter(
                (a) => a.approvalId !== parsed.approvalId,
              ),
            };
          });
          return;
        }
        if (parsed.type === "revoked") {
          source.close();
          setStreamConnected(false);
          setRevokedReason(parsed.reason);
          setPhase("revoked");
        }
      } catch {}
    };

    source.onerror = () => {
      setStreamConnected(false);
      if (!receivedSnapshot) {
        source.close();
        if (link.token) {
          setPhase("join");
        } else {
          setRevokedReason("Your group session expired or was revoked. Open the full invite link.");
          setPhase("revoked");
        }
      }
    };

    return () => {
      source.close();
    };
  }, [link.inviteId, link.token, isStreamActive]);

  const messageCount = group?.messages.length ?? 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scroll to latest message when new group messages arrive
  useEffect(() => {
    if (messageCount === 0) return;
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messageCount]);

  const handleJoin = async () => {
    if (!link.inviteId || !link.token || joining) return;
    setJoining(true);
    setJoinError(null);
    const cleanedHandle = normalizeGroupHandleInput(handleDraft);
    const trimmedName = displayName.trim();
    try {
      const response = await fetch(`${GROUP_GUEST_ROUTE_PREFIX}/redeem`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          inviteId: link.inviteId,
          token: link.token,
          ...(trimmedName ? { label: trimmedName } : {}),
          ...(cleanedHandle ? { handle: cleanedHandle } : {}),
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        readonly group?: GroupGuestView;
        readonly member?: GroupHumanMember;
        readonly allowAgentBridge?: boolean;
        readonly message?: string;
      };
      if (!response.ok || !data.group || !data.member) {
        setJoinError(data.message ?? gt`Could not join this group.`);
        setJoining(false);
        return;
      }
      try {
        window.sessionStorage.setItem(guestInviteSessionKey(link.inviteId), link.fullInviteUrl);
      } catch {}
      joinedInSessionRef.current = true;
      stripTokenFromAddressBar();
      setGroup(data.group);
      setMember(data.member);
      setAllowAgentBridge(data.allowAgentBridge === true);
      setPhase("connected");
    } catch {
      setJoinError(gt`Could not reach the host server.`);
    }
    setJoining(false);
  };

  const handleSend = async () => {
    const text = messageDraft.trim();
    if (!text || sending || !link.inviteId) return;
    setSending(true);
    setSendError(null);
    try {
      const response = await fetch(
        `${GROUP_GUEST_ROUTE_PREFIX}/send?${new URLSearchParams([[GROUP_GUEST_INVITE_PARAM, link.inviteId]]).toString()}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text }),
        },
      );
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as {
          readonly reason?: string;
          readonly message?: string;
        };
        if (response.status === 403) {
          setRevokedReason(data.message ?? gt`Your access to this group was revoked.`);
          setPhase("revoked");
        } else {
          setSendError(data.message ?? gt`Could not send message.`);
        }
      } else {
        setMessageDraft("");
      }
    } catch {
      setSendError(gt`Network error while sending message.`);
    }
    setSending(false);
  };

  const handleLeave = async () => {
    if (!link.inviteId || leaving) return;
    setLeaving(true);
    await requestGuestLeave(link.inviteId);
    try {
      window.sessionStorage.removeItem(guestInviteSessionKey(link.inviteId));
    } catch {}
    setLeaving(false);
    setRevokedReason(gt`You left this group.`);
    setPhase("revoked");
  };

  const handleDecideApproval = async (approvalId: string, decision: GroupApprovalDecision) => {
    if (!link.inviteId || decidingApprovalId !== null) return;
    setDecidingApprovalId(approvalId);
    const ok = await requestGuestApprovalDecision(link.inviteId, approvalId, decision);
    setDecidingApprovalId(null);
    if (!ok) {
      setSendError(gt`Could not submit approval decision.`);
    }
  };

  if (phase === "checking") {
    return (
      <StandalonePage>
        <div className="flex flex-col items-center gap-3 py-8 text-center">
          <Spinner />
          <p className="text-sm text-muted-foreground">
            <T>Connecting to group...</T>
          </p>
        </div>
      </StandalonePage>
    );
  }

  if (phase === "revoked") {
    return (
      <StandalonePage>
        <StandalonePageHeader
          title={gt`Group access unavailable`}
          description={revokedReason || gt`This invite link is no longer active.`}
        />
        <div className="mt-4 flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">
          <ShieldAlertIcon className="size-4 shrink-0" />
          <T>Ask the group owner for a fresh invite link to rejoin.</T>
        </div>
      </StandalonePage>
    );
  }

  if (phase === "join" || !group || !member) {
    return (
      <StandalonePage>
        <StandalonePageHeader
          title={gt`Join collaborative group`}
          description={gt`Enter your name to join directly in the browser, no app install required. You only have access to this single group.`}
        />
        <form
          className="mt-6 space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void handleJoin();
          }}
        >
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground" htmlFor="guest-name">
              <T>Display name</T>
            </label>
            <Input
              id="guest-name"
              value={displayName}
              placeholder={gt`e.g. Alice`}
              autoFocus
              disabled={joining}
              onChange={(event) => setDisplayName(event.currentTarget.value)}
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground" htmlFor="guest-handle">
              <T>@handle (optional)</T>
            </label>
            <Input
              id="guest-handle"
              value={handleDraft}
              placeholder={gt`e.g. alice`}
              disabled={joining}
              onChange={(event) => setHandleDraft(event.currentTarget.value)}
            />
          </div>
          {joinError ? <p className="text-xs text-destructive">{joinError}</p> : null}
          <Button className="w-full" disabled={joining} type="submit">
            {joining ? <Spinner size="sm" /> : <UsersIcon className="size-4" />}
            {joining ? gt`Joining...` : gt`Join group`}
          </Button>
        </form>
      </StandalonePage>
    );
  }

  const effectiveBridgeHandle = bridgeHandle.trim() || `${member.handle}-local`;
  const bridgeCommand = buildBridgeCliCommand({
    inviteUrl: link.fullInviteUrl,
    handle: effectiveBridgeHandle,
    executor: bridgeExecutor,
  });

  return (
    <div className="flex h-dvh flex-col bg-background text-foreground">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <UsersIcon className="size-4 shrink-0 text-muted-foreground" />
            <h1 className="truncate text-sm font-semibold">{group.title}</h1>
            <span
              className={`size-2 rounded-full ${streamConnected ? "bg-success" : "bg-warning"}`}
              aria-label={streamConnected ? gt`Connected` : gt`Reconnecting`}
            />
          </div>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {group.participants.map((p) => (
              <GroupParticipantPill
                key={p.handle}
                participant={p}
                busy={group.busyHandles.includes(p.handle)}
              />
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Badge size="sm" variant="outline">
            <Var>{`${member.label} (@${member.handle})`}</Var>
          </Badge>
          {allowAgentBridge && link.token ? (
            <Button size="xs" variant="outline" onClick={() => setBridgeModalOpen(true)}>
              <LaptopIcon className="size-3.5" />
              <T>Connect my local agent</T>
            </Button>
          ) : null}
          <Button size="xs" variant="ghost" disabled={leaving} onClick={() => void handleLeave()}>
            {leaving ? <Spinner size="sm" /> : <LogOutIcon className="size-3.5" />}
            <T>Leave</T>
          </Button>
        </div>
      </header>

      <main className="flex-1 overflow-y-auto scrollbar-gutter-both px-4 py-4">
        <div className="mx-auto max-w-3xl">
          <GroupMessageList
            messages={group.messages}
            participants={group.participants}
            busyHandles={group.busyHandles}
            liveProgress={[...liveProgressByHandle.values()]}
            pendingApprovals={group.pendingApprovals}
            currentMemberHandle={member.handle}
            currentMemberId={member.memberId}
            decidingApprovalId={decidingApprovalId}
            onDecideApproval={(approvalId, decision) =>
              void handleDecideApproval(approvalId, decision)
            }
            requireExplicitMention={group.requireExplicitMention}
          />
          <div ref={messagesEndRef} />
        </div>
      </main>

      <div className="mx-auto w-full max-w-3xl">
        {sendError ? <p className="px-3 pb-1 text-xs text-destructive">{sendError}</p> : null}
        <GroupMentionComposer
          value={messageDraft}
          onChange={setMessageDraft}
          onSend={() => void handleSend()}
          sending={sending}
          participants={group.participants}
          members={group.members}
          currentMemberHandle={member.handle}
          requireExplicitMention={group.requireExplicitMention}
        />
      </div>

      <Dialog open={bridgeModalOpen} onOpenChange={setBridgeModalOpen}>
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              <span className="flex items-center gap-2">
                <TerminalIcon className="size-4" />
                <T>Connect your local agent</T>
              </span>
            </DialogTitle>
            <DialogDescription>
              <T>
                Run this command in your local project directory so teammates can @mention your
                local agent. Everything executes on your machine under your control.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-3">
              <div className="grid gap-2 sm:grid-cols-2">
                <Input
                  value={bridgeHandle}
                  placeholder={effectiveBridgeHandle}
                  onChange={(event) => setBridgeHandle(event.currentTarget.value)}
                />
                <select
                  aria-label={gt`Local executor`}
                  value={bridgeExecutor}
                  onChange={(event) =>
                    setBridgeExecutor(
                      event.currentTarget.value as "claude" | "codex" | "shell" | "echo",
                    )
                  }
                  className="h-9 rounded-md border border-border bg-background px-2.5 text-xs text-foreground"
                >
                  <option value="claude">{gt`Claude Code CLI (claude -p)`}</option>
                  <option value="codex">{gt`Codex CLI (codex exec)`}</option>
                  <option value="shell">{gt`Custom shell (--cmd)`}</option>
                  <option value="echo">{gt`Echo test`}</option>
                </select>
              </div>
              <div className="rounded-lg border border-border bg-muted/40 p-3">
                <code className="block break-all font-mono text-xs text-foreground">
                  {bridgeCommand}
                </code>
              </div>
              <Button size="sm" onClick={() => copyToClipboard(bridgeCommand, undefined)}>
                {copiedCmd ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
                {copiedCmd ? gt`Copied` : gt`Copy command`}
              </Button>
            </div>
          </DialogPanel>
          <DialogFooter variant="bare">
            <Button variant="outline" onClick={() => setBridgeModalOpen(false)}>
              <T>Done</T>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
