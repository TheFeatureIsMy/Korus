import { cn } from "~/lib/utils";

export function ComposerFrostOverlay({
  frozen,
  className,
}: {
  readonly frozen: boolean;
  readonly theme: "light" | "dark";
  readonly className?: string;
}) {
  if (!frozen) return null;
  return (
    <div
      aria-hidden="true"
      data-composer-frost-frozen="true"
      className={cn(
        "pointer-events-none absolute inset-0 rounded-[inherit] bg-primary/5 backdrop-blur-xs transition-opacity duration-200 dark:bg-primary/10",
        className,
      )}
    />
  );
}
