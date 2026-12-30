import * as Option from "effect/Option";
import { HttpServerRequest } from "effect/http";

const firstHeaderToken = (value: string | undefined): string => value?.split(",")[0]?.trim() ?? "";

/**
 * `HttpServerRequest.toURL` that honors the first `X-Forwarded-Proto` and `X-Forwarded-Host`.
 * Pathname stays `request.url` because asset/upload handlers slice route prefixes off it;
 * DPoP re-applies `X-Forwarded-Prefix` separately.
 */
export const requestUrl = (request: HttpServerRequest.HttpServerRequest): Option.Option<URL> => {
  const forwardedProto = firstHeaderToken(request.headers["x-forwarded-proto"]);
  const protocol =
    forwardedProto === "https" || forwardedProto === "http"
      ? forwardedProto
      : (request.protocol ?? "http");
  const forwardedHost = firstHeaderToken(request.headers["x-forwarded-host"]);
  const host = forwardedHost || request.headers.host || "localhost";
  try {
    // Prefix paths with `.` so leading `//` cannot replace the host.
    return Option.some(
      new URL(
        request.url.startsWith("/") ? `.${request.url}` : request.url,
        `${protocol}://${host}`,
      ),
    );
  } catch {
    return Option.none();
  }
};
