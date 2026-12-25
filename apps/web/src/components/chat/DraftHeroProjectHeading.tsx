import { useGT } from "gt-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { observeResize } from "~/lib/observeResize";
import { RotatingText } from "../reactbits/RotatingText";

const PROJECT_SLOT = "\uE000";

function renderHeadingProbe(
  text: string,
  targetVerb: string,
  rotatingWords: readonly string[],
): ReactNode {
  const idx = text.indexOf(targetVerb);
  if (idx === -1) return text;
  const head = text.slice(0, idx);
  const tail = text.slice(idx + targetVerb.length);
  return (
    <>
      {head}
      <span className="rb-rot-wrap">
        {rotatingWords.map((word) => (
          <span key={word} className="col-start-1 row-start-1">
            {word}
          </span>
        ))}
      </span>
      {tail}
    </>
  );
}

function renderWithRotatingVerb(
  text: string,
  targetVerb: string,
  rotatingWords: readonly string[],
): ReactNode {
  const idx = text.indexOf(targetVerb);
  if (idx === -1) {
    return text;
  }
  const head = text.slice(0, idx);
  const tail = text.slice(idx + targetVerb.length);
  return (
    <>
      {head || null}
      <RotatingText words={rotatingWords} />
      {tail}
    </>
  );
}

export function DraftHeroProjectHeading({
  children,
  projectName,
}: {
  children: ReactNode;
  projectName: string;
}) {
  const gt = useGT();
  // One sentence for translators; the layout places the project picker at the placeholder.
  // The flex gap stands in for the space before it; the suffix keeps its own leading space.
  const [before = "", after = ""] = gt`What should we build in ${{ project: PROJECT_SLOT }}?`.split(
    PROJECT_SLOT,
  );
  const buildIn = before.trim();
  const buildInSuffix = after.trimEnd();
  const stackedHeadline = gt`What should we build?`;
  const isZh =
    buildInSuffix.includes("构建") || buildIn.includes("构建") || stackedHeadline.includes("构建");
  const targetVerb = isZh ? "构建" : "build";
  const rotatingWords = isZh
    ? (["构建", "重构", "排查", "审查"] as const)
    : (["build", "refactor", "debug", "review"] as const);
  const containerRef = useRef<HTMLDivElement>(null);
  const inlineRef = useRef<HTMLSpanElement>(null);
  const [fitsInline, setFitsInline] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the heading against its container via ResizeObserver to choose inline or stacked layout
  useLayoutEffect(() => {
    const container = containerRef.current;
    const inline = inlineRef.current;
    if (!container || !inline) return;

    // Measure the full inline heading independently of its current layout, so
    // moving the name below it cannot make the fit check oscillate.
    const update = () =>
      setFitsInline(
        inline.getBoundingClientRect().width <= container.getBoundingClientRect().width,
      );
    update();
    return observeResize([container, inline], update);
  }, []);

  return (
    <div ref={containerRef} className="group/draft-hero relative w-full" data-inline={fitsInline}>
      <span
        aria-hidden="true"
        className="pointer-events-none invisible absolute inset-x-0 top-0 h-0 overflow-hidden"
      >
        <span
          ref={inlineRef}
          className="flex w-max items-baseline gap-2 whitespace-nowrap font-normal text-3xl tracking-tight"
        >
          <span>{renderHeadingProbe(buildIn, targetVerb, rotatingWords)}</span>
          <span>
            <span className="font-medium">{projectName}</span>
            {renderHeadingProbe(buildInSuffix, targetVerb, rotatingWords)}
          </span>
        </span>
      </span>
      <h1 className="flex w-full flex-col items-center justify-center gap-2 text-center font-normal text-2xl text-foreground tracking-tight sm:text-3xl lg:group-data-[inline=true]/draft-hero:flex-row">
        <span className="max-w-full lg:group-data-[inline=true]/draft-hero:shrink-0 [@media(max-height:28rem)]:sr-only">
          <span className="lg:group-data-[inline=true]/draft-hero:hidden">
            {renderWithRotatingVerb(stackedHeadline, targetVerb, rotatingWords)}
          </span>
          <span className="hidden lg:group-data-[inline=true]/draft-hero:inline">
            {renderWithRotatingVerb(buildIn, targetVerb, rotatingWords)}
          </span>
        </span>
        <span className="flex min-w-0 max-w-full items-baseline justify-center text-base tracking-normal lg:group-data-[inline=true]/draft-hero:text-3xl lg:group-data-[inline=true]/draft-hero:tracking-tight">
          <span className="min-w-0">{children}</span>
          <span className="hidden shrink-0 whitespace-pre lg:group-data-[inline=true]/draft-hero:inline [@media(max-height:28rem)]:hidden!">
            {renderWithRotatingVerb(buildInSuffix, targetVerb, rotatingWords)}
          </span>
        </span>
      </h1>
    </div>
  );
}
