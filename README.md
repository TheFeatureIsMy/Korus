<p align="center">
  <a href="https://github.com/TheFeatureIsMy/Korus">
    <img src="./assets/prod/black-macos-1024.png" width="96" height="96" alt="Korus logo" />
  </a>
</p>

<h1 align="center">Korus</h1>

<p align="center">
  An independent, multi-surface control plane for coding agents — desktop, web, and mobile.
</p>

<p align="center">
  <a href="https://github.com/TheFeatureIsMy/Korus/releases/latest"><strong>Download Latest Release</strong></a> ·
  <a href="https://github.com/TheFeatureIsMy/Korus/actions/workflows/release.yml">Build Status</a> ·
  <a href="https://github.com/TheFeatureIsMy/Korus/issues">Issues</a>
</p>

---

**Korus** runs coding agents on your own machines and brings them into one fast, unified interface across macOS Desktop, Web, and Mobile. Start a session on your computer, collaborate with teammates and remote agents in group threads, and review or approve changes from anywhere.

It works with **Claude Code**, **Codex**, **Antigravity**, **Grok**, **Qoder**, **Cursor**, **OpenCode**, **Kiro**, **Pi**, **Muse Code**, **fx**, and any **ACP**-compatible agent using your own subscriptions.

## Highlights

- **Bring your own subscriptions.** Korus drives the CLI/agent tools you are already signed in to — no token markup, with built-in multi-account pooling, quota visibility, and automatic failover.
- **Multi-agent group chat.** Invite teammates with single-use links or QR codes, pull local or remote agents across machines via reverse bridge, watch live streaming progress and diff summaries, and enforce strict owner-only remote approvals.
- **Remote & self-hosted ready.** Connect over LAN, Tailscale, Cloudflare Quick Tunnel, or your own SSH / Aliyun VPS cloud relay with end-to-end encryption support.
- **Git & worktree workflow.** Run threads in isolated worktrees, inspect unified/split diffs, and manage commits, branches, and pull requests from one place.
- **Multi-surface.** Shared client runtime across Desktop (Electron), Web (Vite/React), and Mobile (React Native & Nitro UI), with built-in i18n (including English & Chinese).
- **Automatic in-app updates.** Checks [GitHub Releases](https://github.com/TheFeatureIsMy/Korus/releases) automatically on startup and periodically, with differential downloads, SHA-512 verification, and seamless macOS replacement.

## Install

### macOS (Apple Silicon)

1. Download the latest `Korus-<version>-arm64.dmg` from [GitHub Releases](https://github.com/TheFeatureIsMy/Korus/releases/latest).
2. Open the DMG and drag **Korus.app** into **Applications**.
3. Because community builds are currently unsigned, if macOS Gatekeeper blocks the first launch, right-click `Korus.app` → **Open**, or run:

```bash
xattr -cr "/Applications/Korus.app"
```

Once installed, Korus automatically checks for new releases published on this repository and prompts you in-app when an update is available.

### Build from source

Prerequisites: **Node.js 24+**, **pnpm 12+**, and **Rust** (for the native resource monitor).

```bash
pnpm install
# Start development server + web UI
pnpm dev

# Build macOS arm64 desktop DMG with GitHub Releases update feed
T3CODE_DESKTOP_UPDATE_REPOSITORY=TheFeatureIsMy/Korus \
  node scripts/build-desktop-artifact.ts --platform mac --target dmg --arch arm64
```

## Releases & CI

Every push to `main` (and any `v*` tag or manual `workflow_dispatch`) triggers [`.github/workflows/release.yml`](./.github/workflows/release.yml), which automatically resolves the next semantic version, builds the macOS `arm64` `.dmg`/`.zip`/`.blockmap`/`latest-mac.yml`, and publishes a GitHub Release.

## License & Upstream Attribution

The source code in this repository is licensed under the [MIT License](./LICENSE).

> **Unofficial Fork Notice:** Korus is an independent, unofficial fork built on the MIT-licensed source code of T3 Code. It is not affiliated with, endorsed by, or sponsored by T3 Tools, Inc., and uses Korus's own name, branding, and application icons in accordance with [TRADEMARK.md](./TRADEMARK.md).
