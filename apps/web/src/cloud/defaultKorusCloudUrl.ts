const BUILTIN_KORUS_CLOUD_URL = "https://korus.novspaceai.xyz";

/** Build-time Korus Cloud origin, defaulting to the hosted Korus Cloud instance. */
export function defaultKorusCloudUrl(): string {
  const value = import.meta.env.VITE_KORUS_CLOUD_URL?.trim();
  return value ? value : BUILTIN_KORUS_CLOUD_URL;
}

export function shouldEditKorusCloudUrl(savedUrl: string, configured: string | null): boolean {
  return configured === null || (savedUrl.length > 0 && savedUrl !== configured);
}
