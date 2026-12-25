import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";

export function LiquidChromeOrb({
  active = false,
  failed = false,
}: {
  readonly active?: boolean;
  readonly failed?: boolean;
}) {
  return (
    <span
      ref={active ? observeVisibleAnimation : undefined}
      aria-hidden
      className={cn(
        "titanium-chrome-orb inline-block size-4.5 shrink-0",
        active && !failed && "titanium-chrome-orb-active",
        failed && "border-destructive/75",
      )}
    />
  );
}
