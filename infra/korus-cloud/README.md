# Korus Cloud & WSS Relay (Self-Hosted)

Standalone, zero-dependency Node 24 server replacing T3 Connect, Clerk, and Cloudflare Tunnel:

- **Korus Auth**: Email/password accounts with Ed25519 JWTs (`/.well-known/jwks.json`) and rotating refresh tokens.
- **Environment Registry**: Multi-device directory (`POST /v1/environments/link`, `GET /v1/environments`, `DELETE /v1/environments/:envId`) with live online/offline status.
- **443 WSS Reverse Tunnel Data Plane**: Multiplexes HTTP, SSE streaming, and WebSocket upgrades over a single outbound TLS WebSocket from local Korus servers (zero extra helper binaries, no port 22 SSH needed). Supports both single-domain path routing (`/e/<slug>/*`) and wildcard subdomain routing (`<slug>.<KORUS_CLOUD_RELAY_DOMAIN>`).
- **Mobile Push & Activity Store**: `GET /v1/mobile/devices`, `PUT/DELETE /v1/mobile/devices/:deviceId`, and `POST /v1/environments/:envId/activity` with built-in zero-dependency **APNs (HTTP/2 ES256, alert + Live Activity)** and **FCM HTTP v1 (RS256 OAuth2)** push delivery plus automatic invalid-token pruning. An activity post can include `localEnvironmentId`, `threadId`, and `deepLink`. The phone-facing `environmentId` is that local desktop id, so a tap opens `/threads/:environmentId/:threadId`. The cloud registry id stays on the request path and on APNs `korus.environmentId`.
- **Build-time server address**: desktop, web, and Nitro prefill `VITE_KORUS_CLOUD_URL` when it is set. The Expo app prefills `EXPO_PUBLIC_KORUS_CLOUD_URL`. Leave both unset to type the address in the app.
- **Phone approval**: `POST/GET /v1/environments/:envId/device-approvals` and `POST .../:requestId/decision`. The cloud stores only a ciphertext; the computer seals a one-time pairing link to the phone's key after the user matches a 6-digit code.

## Quick Start (Local)

```bash
KORUS_CLOUD_DATA_DIR=./data PORT=8787 node infra/korus-cloud/src/main.ts
```

## Quick Start (Docker Compose)

```bash
cd infra/korus-cloud
KORUS_CLOUD_PUBLIC_URL=https://cloud.example.com docker compose up -d --build
```

## Optional Mobile Push (APNs & FCM)

- **iOS (APNs)**: set `APNS_TEAM_ID`, `APNS_KEY_ID`, `APNS_BUNDLE_ID` (e.g. `com.korus.app`), and `APNS_PRIVATE_KEY` (or `APNS_PRIVATE_KEY_PATH` pointing to your `.p8` file). Set `APNS_SANDBOX=true` for development builds.
- **Android (FCM HTTP v1)**: set `FCM_SERVICE_ACCOUNT_JSON` (or `FCM_SERVICE_ACCOUNT_PATH` pointing to your Firebase service account JSON).
