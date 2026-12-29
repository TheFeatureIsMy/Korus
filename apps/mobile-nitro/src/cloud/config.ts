// Self-hosted Korus Cloud configuration. Unset by default so builds never contact
// upstream T3 Connect / Clerk servers unless explicitly configured.
export const CLERK_PUBLISHABLE_KEY: string | null = null;
export const CLERK_RELAY_JWT_TEMPLATE: string | null = null;
export const RELAY_URL: string | null = null;
export const HOSTED_APP_URL: string | null = null;
export const CLOUD_CONNECT_ENABLED = Boolean(
  CLERK_PUBLISHABLE_KEY && CLERK_RELAY_JWT_TEMPLATE && RELAY_URL,
);

/** Build-time address. Unset leaves the URL field open. */
export const DEFAULT_KORUS_CLOUD_URL: string | null = (() => {
  const value = import.meta.env.VITE_KORUS_CLOUD_URL?.trim();
  return value ? value : null;
})();
