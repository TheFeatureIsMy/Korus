/** Build-time address. Unset leaves the URL field open. */
export function defaultKorusCloudUrl(): string | null {
  const value = import.meta.env.VITE_KORUS_CLOUD_URL?.trim();
  return value ? value : null;
}

export function shouldEditKorusCloudUrl(savedUrl: string, configured: string | null): boolean {
  return configured === null || (savedUrl.length > 0 && savedUrl !== configured);
}
