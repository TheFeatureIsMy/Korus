import { T } from "gt-react";
import { cn } from "~/lib/utils";

import { CommandBlock } from "./CommandBlock";

/**
 * Setup steps for another computer: install `t3`, then run `command`. Both installers are shown
 * because the browser showing this is often not the computer being set up.
 */
export function InstallT3Commands({
  command,
  className,
}: {
  readonly command: string;
  readonly className?: string;
}) {
  return (
    <div className={cn("space-y-2", className)}>
      <CommandBlock command={command} />
      <p className="text-xs text-muted-foreground">
        <T>
          Run this on the computer hosting your workspace. If{" "}
          <code className="font-mono">korus</code> is not on your PATH, add{" "}
          <code className="font-mono">~/.local/bin</code> or use{" "}
          <code className="font-mono">npx t3@latest</code>.
        </T>
      </p>
    </div>
  );
}
