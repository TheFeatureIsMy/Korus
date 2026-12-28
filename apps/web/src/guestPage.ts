import { GROUP_GUEST_PAGE_PATH } from "@t3tools/contracts";

/** The page a guest link opens. It shows one shared thread or group to a browser with no T3 session. */
export const GUEST_PAGE_PATH = "/guest";
export { GROUP_GUEST_PAGE_PATH };

export function isGuestPagePath(pathname: string): boolean {
  return pathname === GUEST_PAGE_PATH || pathname === GROUP_GUEST_PAGE_PATH;
}

export function isGuestPage(): boolean {
  return isGuestPagePath(window.location.pathname);
}
