// No built-in policy page: operators set VITE_PRIVACY_POLICY_URL, and the links stay hidden without it.
export const PRIVACY_POLICY_URL: string | null =
  import.meta.env.VITE_PRIVACY_POLICY_URL?.trim() || null;
