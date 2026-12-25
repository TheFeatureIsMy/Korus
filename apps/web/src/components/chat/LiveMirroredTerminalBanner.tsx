import { T, useGT } from "gt-react";
import { TerminalIcon, XIcon } from "lucide-react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

export function LiveMirroredTerminalBanner({
  terminalId,
  label,
  onOpenTerminal,
  onDismiss,
}: {
  readonly terminalId: string;
  readonly label: string;
  readonly onOpenTerminal: (terminalId: string) => void;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();

  return (
    <div
      role="region"
      aria-label={gt`Live mirrored terminal`}
      className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-card/85 px-3 py-1.5 backdrop-blur-sm [-webkit-app-region:no-drag]"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
          <TerminalIcon className="size-3.5 text-primary" aria-hidden />
          <T>Live terminal running</T>
        </span>
        <Badge size="sm" variant="info">
          {label}
        </Badge>
      </div>

      <div className="flex items-center gap-1.5">
        <Button size="xs" variant="outline" onClick={() => onOpenTerminal(terminalId)}>
          <TerminalIcon className="size-3" aria-hidden />
          <T>Open live terminal</T>
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Dismiss live terminal banner`}
          onClick={onDismiss}
        >
          <XIcon className="size-3.5" aria-hidden />
        </Button>
      </div>
    </div>
  );
}
