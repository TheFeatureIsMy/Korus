import { assert, describe, it } from "@effect/vitest";
import {
  buildSshOneLinerCommand,
  formatSshDestination,
  parseSshInspectOutput,
  parseSshPairingOutput,
} from "./SshBootstrapService.ts";

describe("SshBootstrapService", () => {
  it("formats and validates SSH destinations while rejecting flag or shell injection", () => {
    assert.equal(formatSshDestination({ host: "devbox" }), "devbox");
    assert.equal(formatSshDestination({ host: "10.0.0.5", username: "ubuntu" }), "ubuntu@10.0.0.5");
    assert.equal(formatSshDestination({ host: "alice@gpu.internal", username: "bob" }), "alice@gpu.internal");

    assert.throws(() => formatSshDestination({ host: "-oProxyCommand=evil" }));
    assert.throws(() => formatSshDestination({ host: "host;rm -rf /" }));
    assert.throws(() => formatSshDestination({ host: "devbox", username: "-bad" }));
  });

  it("builds a self-contained one-liner SSH setup command", () => {
    const cmd = buildSshOneLinerCommand({
      host: "gpu-box",
      username: "deploy",
      port: 2222,
      remotePort: 4100,
    });
    assert.include(cmd, "ssh -p 2222 deploy@gpu-box '");
    assert.include(cmd, "t3 --port 4100 --host 127.0.0.1");
    assert.include(cmd, "t3 auth pairing create");
  });

  it("parses SSH inspect sentinel output cleanly", () => {
    const parsed = parseSshInspectOutput(`
OS=Linux 6.8.0 x86_64
NODE=v24.1.0
T3=/usr/local/bin/t3
CLOUDFLARED=/usr/local/bin/cloudflared
TAILSCALE=
`);
    assert.deepEqual(parsed, {
      remoteOs: "Linux 6.8.0 x86_64",
      nodeVersion: "v24.1.0",
      serverInstalled: true,
      serverBinary: "/usr/local/bin/t3",
      cloudflaredInstalled: true,
      tailscaleInstalled: false,
    });
  });

  it("extracts pairing URL and code from remote bootstrap output", () => {
    const parsed = parseSshPairingOutput(`
SERVER_BIN=/usr/local/bin/t3
pairingUrl: https://pair.example.com/pair?code=ABCD-1234
pairingCode: ABCD-1234
`);
    assert.equal(parsed.serverBinary, "/usr/local/bin/t3");
    assert.equal(parsed.pairingUrl, "https://pair.example.com/pair?code=ABCD-1234");
    assert.equal(parsed.pairingCode, "ABCD-1234");
  });
});
