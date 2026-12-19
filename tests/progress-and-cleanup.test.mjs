import test from "node:test";
import assert from "node:assert/strict";
import {
  friendlyStageName,
  formatClock,
  formatRate,
  computeRollingRate,
  estimateRemainingMs,
} from "../comfy-progress.js";
import {
  normalizeCleanupStrength,
  cleanupActive,
  toGrayscale,
  measureLuminanceStats,
  computeBrightnessMatch,
  GAIN_MIN,
  GAIN_MAX,
  OFFSET_MIN,
  OFFSET_MAX,
  describeCleanupReport,
} from "../frame-cleanup.js";

test("comfy-progress formats stage names, clocks, rates, and ETAs", () => {
  assert.equal(friendlyStageName("LTXVAddGuide"), "Adding guide frames");
  assert.equal(friendlyStageName("VAEDecodeHunyuan3D"), "Volume Decoding");
  assert.equal(friendlyStageName("RIFE VFI"), "Interpolating frames (RIFE)");
  assert.equal(friendlyStageName("CustomCamelNode"), "Custom Camel Node");

  assert.equal(formatClock(0), "0:00");
  assert.equal(formatClock(65_000), "1:05");
  assert.equal(formatClock(3_661_000), "1:01:01");

  assert.equal(formatRate(2.5), "2.5 it/s");
  assert.equal(formatRate(0.25), "4.0 s/it");
  assert.equal(formatRate(0), "");

  const rate = computeRollingRate([
    { t: 0, value: 0 },
    { t: 2000, value: 4 },
    { t: 4000, value: 8 },
  ]);
  assert.equal(rate, 2);
  assert.equal(estimateRemainingMs(8, 16, rate), 4000);
  assert.equal(estimateRemainingMs(16, 16, rate), 0);
});

test("frame-cleanup helpers normalize strength, measure luminance, and clamp brightness gain", () => {
  assert.equal(normalizeCleanupStrength("medium"), "medium");
  assert.equal(normalizeCleanupStrength("invalid"), "off");
  assert.equal(cleanupActive({ autoAlign: false, matchBrightness: false, cleanupStrength: "off" }), false);
  assert.equal(cleanupActive({ autoAlign: true, matchBrightness: false, cleanupStrength: "off" }), true);

  const makeUniformImage = (val) => {
    const w = 16, h = 16;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i += 1) {
      data[i * 4] = val;
      data[i * 4 + 1] = val;
      data[i * 4 + 2] = val;
      data[i * 4 + 3] = 255;
    }
    return { width: w, height: h, data };
  };

  const img = makeUniformImage(100);
  const gray = toGrayscale(img);
  assert.equal(gray.length, 16 * 16);
  assert.ok(Math.abs(gray[0] - 100) < 1);

  const refStats = measureLuminanceStats(makeUniformImage(180));
  const darkStats = measureLuminanceStats(makeUniformImage(90));
  const match = computeBrightnessMatch(refStats, darkStats);
  assert.ok(match.gain >= GAIN_MIN && match.gain <= GAIN_MAX);
  assert.ok(match.offset >= OFFSET_MIN && match.offset <= OFFSET_MAX);

  const summary = describeCleanupReport({
    alignedFrames: 3,
    maxShift: 4.2,
    brightnessMatchedFrames: 3,
    denoisedFrames: 3,
    cleanupStrength: "light",
  });
  assert.ok(typeof summary === "string" && summary.length > 0);
});
