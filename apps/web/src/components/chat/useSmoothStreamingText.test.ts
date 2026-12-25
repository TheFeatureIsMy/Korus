import { assert, describe, it } from "vite-plus/test";
import { commonPrefixLength, nextSmoothRevealLength } from "./useSmoothStreamingText";

describe("nextSmoothRevealLength", () => {
  it("finishes small tails immediately and eases larger paragraph bursts cleanly", () => {
    const sample = "Hello world, this is a streamed Gemini-style response.";
    assert.equal(nextSmoothRevealLength(sample.length - 2, sample.length, sample), sample.length);

    let cursor = 0;
    const steps: number[] = [];
    while (cursor < sample.length) {
      const next = nextSmoothRevealLength(cursor, sample.length, sample);
      assert.isAbove(next, cursor);
      steps.push(next - cursor);
      cursor = next;
    }
    assert.equal(cursor, sample.length);
    assert.isAbove(steps.length, 2);
  });

  it("drains large settled buffers smoothly faster than live trickle within ~0.5s", () => {
    const sample = "A".repeat(1500);
    const liveStep = nextSmoothRevealLength(0, sample.length, sample, false);
    const settlingStep = nextSmoothRevealLength(0, sample.length, sample, true);
    assert.isAbove(settlingStep, liveStep);
    assert.isBelow(settlingStep, sample.length);

    for (const settling of [false, true]) {
      let cursor = 0;
      let frames = 0;
      while (cursor < sample.length) {
        const next = nextSmoothRevealLength(cursor, sample.length, sample, settling);
        assert.isAbove(next, cursor);
        cursor = next;
        frames += 1;
        assert.isBelow(frames, 200);
      }
      assert.equal(cursor, sample.length);
      if (settling) {
        assert.isAtLeast(frames, 12);
        assert.isAtMost(frames, 40);
      }
    }
  });

  it("never slices inside a UTF-16 surrogate pair", () => {
    const sample = "Status: 🚀 launched cleanly";
    const smallSample = "Status: 🚀 go";
    const next = nextSmoothRevealLength(7, smallSample.length, smallSample, false);
    const revealed = smallSample.slice(0, next);
    assert.isTrue(revealed === "Status: 🚀" || revealed.startsWith("Status: 🚀"));
    assert.equal(nextSmoothRevealLength(6, sample.length, sample, false), 10);
  });

  it("computes surrogate-safe common prefixes when streaming text switches sentences", () => {
    assert.equal(commonPrefixLength("First sentence", "First sentence continues"), 14);
    assert.equal(commonPrefixLength("First sentence", "Second heading"), 0);
    assert.equal(commonPrefixLength("Analyzing Step 1", "Analyzing Step 2"), 15);
    assert.equal(commonPrefixLength("Status: \uD83D\uDE80", "Status: \uD83D\uDE00"), 8);
  });
});
