export const THREAD_SIDEBAR_WIDTH_STORAGE_KEY = "chat_thread_sidebar_width";
const THREAD_SIDEBAR_DEFAULT_WIDTH = 20 * 16;
const THREAD_SIDEBAR_RESPONSIVE_MIN_WIDTH = 288;
const THREAD_SIDEBAR_RESPONSIVE_MAX_WIDTH = 352;
const THREAD_SIDEBAR_RESPONSIVE_RATIO = 0.22;
const THREAD_SIDEBAR_MIN_WIDTH_REM = 16;
const THREAD_SIDEBAR_MIN_WIDTH = THREAD_SIDEBAR_MIN_WIDTH_REM * 16;
export const THREAD_MAIN_CONTENT_MIN_WIDTH = 40 * 16;

// The sidebar's rows and footer are sized in rem, so a larger interface font needs a wider minimum.
export function resolveThreadSidebarMinimumWidth(
  brandWidth: number,
  interfaceFontSize: number,
): number {
  return Math.max(
    THREAD_SIDEBAR_MIN_WIDTH,
    THREAD_SIDEBAR_MIN_WIDTH_REM * interfaceFontSize,
    Math.ceil(brandWidth),
  );
}

export function resolveThreadSidebarMaximumWidth(
  viewportWidth: number,
  minimumWidth = THREAD_SIDEBAR_MIN_WIDTH,
): number {
  return Math.max(minimumWidth, Math.floor(viewportWidth) - THREAD_MAIN_CONTENT_MIN_WIDTH);
}

export function clampThreadSidebarWidth(
  width: number,
  minimumWidth: number,
  maximumWidth: number,
): number {
  return Math.min(maximumWidth, Math.max(minimumWidth, width));
}

export function resolveDefaultThreadSidebarWidth(
  viewportWidth: number | undefined = typeof window !== "undefined" ? window.innerWidth : undefined,
): number {
  if (typeof viewportWidth !== "number" || !Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return THREAD_SIDEBAR_DEFAULT_WIDTH;
  }
  return Math.min(
    THREAD_SIDEBAR_RESPONSIVE_MAX_WIDTH,
    Math.max(
      THREAD_SIDEBAR_RESPONSIVE_MIN_WIDTH,
      Math.round(viewportWidth * THREAD_SIDEBAR_RESPONSIVE_RATIO),
    ),
  );
}

export function resolveInitialThreadSidebarWidth(
  storedWidth: number | null,
  viewportWidth?: number,
): number {
  return storedWidth === null
    ? resolveDefaultThreadSidebarWidth(viewportWidth)
    : Math.max(THREAD_SIDEBAR_MIN_WIDTH, storedWidth);
}
