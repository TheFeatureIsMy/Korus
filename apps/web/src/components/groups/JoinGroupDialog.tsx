import {
  isJoinedGroupClientError,
  redeemGroupInvite,
} from "@t3tools/client-runtime/groups/guest-room-client";
import {
  formatGroupHostLabel,
  type JoinedGroupRoom,
} from "@t3tools/client-runtime/groups/joined-rooms";
import type { GroupGuestView } from "@t3tools/contracts";
import {
  normalizeGroupHandleInput,
  parseGroupInviteUrl,
  type ParsedGroupInviteUrl,
} from "@t3tools/shared/groupInviteUrl";
import { T, useGT } from "gt-react";
import { Link2Icon, ShieldCheckIcon, UsersIcon } from "lucide-react";
import { useState } from "react";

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
import { toastManager } from "../ui/toast";
import { saveJoinedGroupRoom } from "./joinedGroupStorage";

type RedeemOutcome =
  | {
      readonly ok: true;
      readonly room: JoinedGroupRoom;
      readonly group: GroupGuestView;
    }
  | {
      readonly ok: false;
      readonly message: string;
    };

async function submitGroupInviteRedeem(input: {
  readonly baseUrl: string;
  readonly inviteId: string;
  readonly token: string;
  readonly label?: string;
  readonly handle?: string;
  readonly fallbackError: string;
}): Promise<RedeemOutcome> {
  try {
    const result = await redeemGroupInvite({
      baseUrl: input.baseUrl,
      inviteId: input.inviteId,
      token: input.token,
      ...(input.label ? { label: input.label } : {}),
      ...(input.handle ? { handle: input.handle } : {}),
    });
    return { ok: true, room: result.room, group: result.group };
  } catch (err) {
    if (isJoinedGroupClientError(err)) {
      return { ok: false, message: err.message };
    }
    return { ok: false, message: input.fallbackError };
  }
}

export interface JoinGroupIntent {
  readonly action?: ParsedGroupInviteUrl["action"];
  readonly suggestedAgentHandle?: string;
  readonly suggestedRolePrompt?: string;
}

export function JoinGroupDialog({
  open,
  onOpenChange,
  onJoined,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onJoined: (
    room: JoinedGroupRoom,
    initialGroup: GroupGuestView,
    intent?: JoinGroupIntent,
  ) => void;
}) {
  const gt = useGT();
  const [inviteInput, setInviteInput] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [handleDraft, setHandleDraft] = useState("");
  const [joining, setJoining] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const parsedInvite = parseGroupInviteUrl(inviteInput);
  const hostLabel = parsedInvite ? formatGroupHostLabel(parsedInvite.baseUrl) : null;

  const handleJoin = async () => {
    if (!parsedInvite || joining) return;
    setJoining(true);
    setErrorText(null);
    const cleanedHandle = normalizeGroupHandleInput(handleDraft);
    const trimmedLabel = displayName.trim();
    const outcome = await submitGroupInviteRedeem({
      baseUrl: parsedInvite.baseUrl,
      inviteId: parsedInvite.inviteId,
      token: parsedInvite.token,
      ...(trimmedLabel ? { label: trimmedLabel } : {}),
      ...(cleanedHandle ? { handle: cleanedHandle } : {}),
      fallbackError: gt`Could not reach the host server.`,
    });
    setJoining(false);
    if (!outcome.ok) {
      setErrorText(outcome.message);
      return;
    }
    saveJoinedGroupRoom(outcome.room);
    toastManager.add({
      type: "success",
      title: gt`Joined group`,
      description: outcome.room.title,
    });
    setInviteInput("");
    setDisplayName("");
    setHandleDraft("");
    setErrorText(null);
    onJoined(outcome.room, outcome.group, {
      ...(parsedInvite.action !== undefined ? { action: parsedInvite.action } : {}),
      ...(parsedInvite.suggestedAgentHandle !== undefined
        ? { suggestedAgentHandle: parsedInvite.suggestedAgentHandle }
        : {}),
      ...(parsedInvite.suggestedRolePrompt !== undefined
        ? { suggestedRolePrompt: parsedInvite.suggestedRolePrompt }
        : {}),
    });
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <Link2Icon className="size-4" />
              <T>Join collaborative group</T>
            </span>
          </DialogTitle>
          <DialogDescription>
            <T>
              Paste a single-group invite link from another host. Access is strictly scoped to this
              group room and does not expose their server or other threads.
            </T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <form
            id="join-group-form"
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void handleJoin();
            }}
          >
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground" htmlFor="join-group-url">
                <T>Invite link</T>
              </label>
              <Input
                id="join-group-url"
                value={inviteInput}
                placeholder="https://host.example.com/group-guest?invite=...#token=..."
                autoFocus
                disabled={joining}
                onChange={(event) => {
                  setInviteInput(event.currentTarget.value);
                  setErrorText(null);
                }}
              />
              {hostLabel ? (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-2xs text-muted-foreground">
                  <ShieldCheckIcon className="size-3.5 text-success" />
                  <T>Invite verified for host</T>
                  <Badge size="sm" variant="outline">
                    {hostLabel}
                  </Badge>
                  {parsedInvite?.action === "share-agent" ? (
                    <Badge size="sm" variant="secondary">
                      <T>Agent share requested</T>
                    </Badge>
                  ) : null}
                </div>
              ) : inviteInput.trim().length > 0 ? (
                <p className="text-2xs text-destructive">
                  <T>Paste the full invite link including ?invite=... and #token=...</T>
                </p>
              ) : null}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground" htmlFor="join-group-name">
                  <T>Display name (optional)</T>
                </label>
                <Input
                  id="join-group-name"
                  value={displayName}
                  placeholder={gt`e.g. Alice`}
                  disabled={joining}
                  onChange={(event) => setDisplayName(event.currentTarget.value)}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground" htmlFor="join-group-handle">
                  <T>@handle (optional)</T>
                </label>
                <Input
                  id="join-group-handle"
                  value={handleDraft}
                  placeholder={gt`e.g. alice`}
                  disabled={joining}
                  onChange={(event) => setHandleDraft(event.currentTarget.value)}
                />
              </div>
            </div>

            {errorText ? <p className="text-xs text-destructive">{errorText}</p> : null}
          </form>
        </DialogPanel>

        <DialogFooter>
          <Button variant="outline" disabled={joining} onClick={() => onOpenChange(false)}>
            <T>Cancel</T>
          </Button>
          <Button form="join-group-form" type="submit" disabled={joining || !parsedInvite}>
            {joining ? <Spinner size="sm" /> : <UsersIcon className="size-3.5" />}
            {joining ? gt`Joining...` : gt`Join group`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
