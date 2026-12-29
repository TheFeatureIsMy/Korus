import { normalizeRemotePathname } from "@t3tools/shared/remote";

export * from "@t3tools/shared/advertisedEndpoint";

export const environmentEndpointUrl = (httpBaseUrl: string, pathname: string): string => {
  const url = new URL(httpBaseUrl);
  const basePath = normalizeRemotePathname(url.pathname).replace(/\/+$/, "");
  const suffix = pathname.startsWith("/") ? pathname : `/${pathname}`;
  url.pathname = basePath ? `${basePath}${suffix}` : suffix;
  url.search = "";
  url.hash = "";
  return url.toString();
};
