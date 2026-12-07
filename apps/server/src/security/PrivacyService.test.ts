import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as PrivacyService from "./PrivacyService.ts";

const layerTest = PrivacyService.layer.pipe(
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-privacy-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect("manages E2EE key initialization, seal/open roundtrip, and key rotation", () =>
  Effect.gen(function* () {
    const privacy = yield* PrivacyService.PrivacyService;
    const initial = yield* privacy.getStatus;
    assert.isFalse(initial.relayE2eeEnabled);
    assert.isFalse(initial.keyPresent);

    const enabled = yield* privacy.setRelayE2ee({ enabled: true });
    assert.isTrue(enabled.relayE2eeEnabled);
    assert.isTrue(enabled.keyPresent);
    assert.isString(enabled.keyFingerprint);

    const sealed = yield* privacy.seal({
      contextPath: "relay/awareness",
      plaintext: "Secret thread title",
      aad: "env-1",
    });
    assert.isTrue(sealed.envelope.startsWith("e2ee.v1."));

    const opened = yield* privacy.open({
      contextPath: "relay/awareness",
      envelope: sealed.envelope,
      aad: "env-1",
    });
    assert.strictEqual(opened.plaintext, "Secret thread title");

    const rotated = yield* privacy.rotateKey;
    assert.notStrictEqual(rotated.keyFingerprint, enabled.keyFingerprint);

    const failAfterRotate = yield* Effect.flip(
      privacy.open({
        contextPath: "relay/awareness",
        envelope: sealed.envelope,
        aad: "env-1",
      }),
    );
    assert.include(failAfterRotate.message, "decrypt");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
