import { resolveFilesystemReadAccess } from "@t3tools/client-runtime/state/filesystem";
import { useEnvironmentPresentation } from "../state/presentation";
import { useEnvironmentQuery } from "../state/query";
import { resolveMobileMarkdownMediaSource } from "../lib/markdownMediaSource";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { MarkdownImageSourceResolver } from "./SelectableMarkdownText.types";
import { normalizeNativeMarkdownUrl } from "../lib/markdownLinks";
import { useCallback, useRef } from "react";
import * as Option from "effect/Option";

import { m } from "../i18n/messages";
import { assetEnvironment } from "../state/assets";
import { environmentSession, usePreparedConnection } from "../state/session";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";

export function useMarkdownImageSource(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly workspaceRoot: string | null;
  readonly captured?: boolean;
}): MarkdownImageSourceResolver {
  const { environmentId, threadId, workspaceRoot, captured } = props;
  const connection = usePreparedConnection(environmentId);
  const environment = useEnvironmentPresentation(environmentId);
  const connectionPhase = environment.presentation?.connection.phase;
  const session = useEnvironmentQuery(environmentSession.sessionStateAtom(environmentId));
  const fileAccess = resolveFilesystemReadAccess(
    {
      isCatalogReady: environment.isReady,
      connection: environment.presentation?.connection ?? null,
      session: session.data,
      sessionError: session.error,
    },
    m,
  );
  const httpBaseUrl = Option.isSome(connection) ? connection.value.httpBaseUrl : null;
  const createUrl = useAtomQueryRunner(assetEnvironment.createUrl, { reportFailure: false });
  // A signed URL is served over HTTP and outlives the socket, so a reconnect keeps
  // the image already on screen instead of dropping it until the next resolver.
  const shown = useRef(
    new Map<string, { readonly uri: string; readonly expiresAt: number; readonly base: string }>(),
  );
  return useCallback(
    async (image) => {
      const media = resolveMobileMarkdownMediaSource(image.href, {
        threadId: threadId ?? undefined,
        workspaceRoot,
        imageEmbed: true,
      });
      if (media?.access === "direct") return { uri: normalizeNativeMarkdownUrl(media.uri) };
      if (captured || media === null || media.access === "unavailable")
        throw new Error("Markdown image is unavailable");
      const resourceKey = JSON.stringify(media.resource);
      if (connectionPhase === "reconnecting") {
        const kept = shown.current.get(resourceKey);
        // A route that changed invalidates the URL; an unknown one is the cleared route of this reconnect.
        if (
          kept !== undefined &&
          kept.expiresAt > Date.now() &&
          (httpBaseUrl === null || kept.base === httpBaseUrl)
        )
          return { uri: kept.uri };
        throw new Error("Markdown image is unavailable");
      }
      if (
        !fileAccess.canReadFiles ||
        httpBaseUrl === null ||
        connectionPhase === "offline" ||
        connectionPhase === "error" ||
        connectionPhase === "unsupported"
      )
        throw new Error("Markdown image is unavailable");
      const result = await createUrl({ environmentId, input: { resource: media.resource } });
      if (result._tag !== "Success") throw new Error("Could not authorize Markdown image");
      const uri = resolveAssetUrl(httpBaseUrl, result.value.relativeUrl);
      if (uri === null) throw new Error("Markdown image URL is invalid");
      shown.current.set(resourceKey, { uri, expiresAt: result.value.expiresAt, base: httpBaseUrl });
      return { uri };
    },
    [
      captured,
      fileAccess.canReadFiles,
      connectionPhase,
      createUrl,
      environmentId,
      httpBaseUrl,
      threadId,
      workspaceRoot,
    ],
  );
}
