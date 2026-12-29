// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- Standalone zero-dependency Node 24 service entrypoint.
import * as NodePath from "node:path";

import { readPushConfigFromEnv } from "./push.ts";
import { createKorusCloudServer } from "./server.ts";

const port = Number.parseInt(process.env.PORT ?? "8787", 10);
const host = process.env.HOST?.trim() || "0.0.0.0";
const dataDir = NodePath.resolve(process.env.KORUS_CLOUD_DATA_DIR?.trim() || "./data");
const publicUrl = process.env.KORUS_CLOUD_PUBLIC_URL?.trim() || undefined;
const relayBaseDomain = process.env.KORUS_CLOUD_RELAY_DOMAIN?.trim() || undefined;
const inviteCode = process.env.KORUS_CLOUD_INVITE_CODE?.trim() || undefined;
const pushConfig = readPushConfigFromEnv();

const handle = await createKorusCloudServer({
  host,
  port: Number.isFinite(port) ? port : 8787,
  dataDir,
  ...(publicUrl ? { publicUrl } : {}),
  ...(relayBaseDomain ? { relayBaseDomain } : {}),
  ...(inviteCode ? { inviteCode } : {}),
  pushConfig,
});

console.log(
  `[korus-cloud] listening on http://${host}:${handle.port} (publicUrl=${handle.origin}${relayBaseDomain ? `, relayBaseDomain=*.${relayBaseDomain}` : ""}, push=apns:${Boolean(pushConfig.apns)}/fcm:${Boolean(pushConfig.fcm)})`,
);

let shuttingDown = false;
const shutdown = (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[korus-cloud] received ${signal}, shutting down...`);
  void handle.close().finally(() => process.exit(0));
};

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));
