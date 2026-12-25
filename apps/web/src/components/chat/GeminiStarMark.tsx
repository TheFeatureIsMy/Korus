import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import { cn } from "~/lib/utils";

export function GeminiStarMark({
  active = false,
  size = "sm",
  className,
}: {
  readonly active?: boolean;
  readonly size?: "sm" | "md";
  readonly className?: string;
}) {
  return (
    <span
      ref={active ? observeVisibleAnimation : undefined}
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center",
        active ? "gemini-star-active text-primary" : "text-primary/80",
        size === "md" ? "size-4.5" : "size-3.5",
        className,
      )}
    >
      <svg viewBox="0 0 24 24" className="size-full fill-current">
        <path d="M12 2C12.72 7.82 16.18 11.28 22 12C16.18 12.72 12.72 16.18 12 22C11.28 16.18 7.82 12.72 2 12C7.82 11.28 11.28 7.82 12 2Z" />
      </svg>
    </span>
  );
}
