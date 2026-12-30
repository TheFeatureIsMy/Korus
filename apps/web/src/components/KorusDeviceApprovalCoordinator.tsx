import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthAccessWriteScope, type KorusDeviceApprovalRequest } from "@t3tools/contracts";
import { formatDeviceApprovalCode } from "@t3tools/shared/korusDeviceApproval";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { m as resolveMessage } from "~/i18n/messages";
import { serverEnvironment } from "~/state/server";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { useEnvironmentQuery, useEnvironmentQueryRefresh } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";

export const connectMobileDialogOpenAtom = Atom.make(false).pipe(Atom.keepAlive);

/**
 * Asks this computer to approve a phone that signed in to the same Korus Cloud account.
 * The phone shows the same code; approving seals a one-time pairing link to that phone's key.
 */
export function KorusDeviceApprovalCoordinator() {
  const gt = useGT();
  const connectMobileDialogOpen = useAtomValue(connectMobileDialogOpenAtom);
  const environmentId = useAtomValue(localEnvironmentIdAtom);
  const canWrite = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const statusAtom =
    environmentId === null
      ? null
      : serverEnvironment.quickTunnelStatus({ environmentId, input: {} });
  const statusQuery = useEnvironmentQuery(canWrite ? statusAtom : null);
  const { refresh } = useEnvironmentQueryRefresh(canWrite ? statusAtom : null);
  const resolveApproval = useAtomCommand(
    serverEnvironment.quickTunnelKorusCloudResolveDeviceApproval,
    {
      reportFailure: false,
    },
  );
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const configured = Boolean(statusQuery.data?.korusCloudConfig);
  const request = earliestPending(statusQuery.data?.pendingDeviceApprovals, dismissed);
  const deviceLabel = request?.deviceLabel ?? gt`this phone`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the local server for phones waiting on Korus Cloud approval
  useEffect(() => {
    if (!configured || !canWrite) return;
    const timer = setInterval(() => refresh(), 4_000);
    return () => clearInterval(timer);
  }, [canWrite, configured, refresh]);

  const settle = async (decision: "approve" | "deny") => {
    if (!environmentId || !request || busy !== null) return;
    setBusy(decision === "approve" ? "approve" : "deny");
    setError(null);
    const result = await resolveApproval({
      environmentId,
      input: { requestId: request.requestId, decision },
    });
    setBusy(null);
    if (result._tag === "Success") {
      setDismissed((current) => new Set(current).add(request.requestId));
      refresh();
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setError(
      failure instanceof Error
        ? (thrownErrorMessage(failure, resolveMessage) ?? failure.message)
        : gt`Could not update this phone request.`,
    );
  };

  return (
    <Dialog
      open={request !== null && !connectMobileDialogOpen}
      onOpenChange={(open) => {
        if (!open && request) {
          setDismissed((current) => new Set(current).add(request.requestId));
          setError(null);
        }
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{gt`Allow ${{ device: deviceLabel }} to connect?`}</DialogTitle>
          <DialogDescription>
            {gt`Confirm this code matches the one on that phone. Approving signs it in to this computer.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <p className="text-center font-mono text-3xl tracking-widest">
            {request ? formatDeviceApprovalCode(request.verificationCode) : ""}
          </p>
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
        </DialogPanel>
        <DialogFooter>
          <Button
            variant="destructive-outline"
            disabled={busy !== null || request === null}
            onClick={() => void settle("deny")}
          >
            {busy === "deny" ? gt`Declining…` : gt`Don't allow`}
          </Button>
          <Button
            disabled={busy !== null || request === null}
            onClick={() => void settle("approve")}
          >
            {busy === "approve" ? gt`Approving…` : gt`Approve`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function earliestPending(
  requests: ReadonlyArray<KorusDeviceApprovalRequest> | undefined,
  dismissed: ReadonlySet<string>,
): KorusDeviceApprovalRequest | null {
  const pending = (requests ?? []).filter((request) => !dismissed.has(request.requestId));
  pending.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  return pending[0] ?? null;
}
