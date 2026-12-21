import test from "node:test";
import assert from "node:assert/strict";
import { bakeProjectiveColorsToGlb } from "../glb-texture.js";
import { parseGlb } from "../glb-viewer.js";

/**
 * Build a minimal valid glTF 2.0 binary (.glb) unit cube centered at origin [-0.5, 0.5]^3
 * with outward face normals (24 vertices, 12 triangles).
 */
function buildSyntheticCubeGlb() {
  const positions = new Float32Array([
    // +Z (front)
    -0.5, -0.5,  0.5,   0.5, -0.5,  0.5,   0.5,  0.5,  0.5,  -0.5,  0.5,  0.5,
    // -Z (back)
     0.5, -0.5, -0.5,  -0.5, -0.5, -0.5,  -0.5,  0.5, -0.5,   0.5,  0.5, -0.5,
    // +X (right)
     0.5, -0.5,  0.5,   0.5, -0.5, -0.5,   0.5,  0.5, -0.5,   0.5,  0.5,  0.5,
    // -X (left)
    -0.5, -0.5, -0.5,  -0.5, -0.5,  0.5,  -0.5,  0.5,  0.5,  -0.5,  0.5, -0.5,
    // +Y (top)
    -0.5,  0.5,  0.5,   0.5,  0.5,  0.5,   0.5,  0.5, -0.5,  -0.5,  0.5, -0.5,
    // -Y (bottom)
    -0.5, -0.5, -0.5,   0.5, -0.5, -0.5,   0.5, -0.5,  0.5,  -0.5, -0.5,  0.5,
  ]);
  const normals = new Float32Array([
    0, 0, 1,  0, 0, 1,  0, 0, 1,  0, 0, 1,
    0, 0,-1,  0, 0,-1,  0, 0,-1,  0, 0,-1,
    1, 0, 0,  1, 0, 0,  1, 0, 0,  1, 0, 0,
   -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
    0, 1, 0,  0, 1, 0,  0, 1, 0,  0, 1, 0,
    0,-1, 0,  0,-1, 0,  0,-1, 0,  0,-1, 0,
  ]);
  const indices = new Uint16Array([
     0, 1, 2,  0, 2, 3,
     4, 5, 6,  4, 6, 7,
     8, 9,10,  8,10,11,
    12,13,14, 12,14,15,
    16,17,18, 16,18,19,
    20,21,22, 20,22,23,
  ]);

  const posBytes = new Uint8Array(positions.buffer);
  const normBytes = new Uint8Array(normals.buffer);
  const idxBytes = new Uint8Array(indices.buffer);
  const binLen = posBytes.byteLength + normBytes.byteLength + idxBytes.byteLength;
  const binPadded = (binLen + 3) & ~3;

  const gltf = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{
      primitives: [{
        attributes: { POSITION: 0, NORMAL: 1 },
        indices: 2,
      }],
    }],
    buffers: [{ byteLength: binPadded }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes.byteLength, target: 34962 },
      { buffer: 0, byteOffset: posBytes.byteLength, byteLength: normBytes.byteLength, target: 34962 },
      { buffer: 0, byteOffset: posBytes.byteLength + normBytes.byteLength, byteLength: idxBytes.byteLength, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 24, type: "VEC3", min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
      { bufferView: 1, componentType: 5126, count: 24, type: "VEC3" },
      { bufferView: 2, componentType: 5123, count: 36, type: "SCALAR" },
    ],
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonPadded = (jsonBytes.byteLength + 3) & ~3;
  const totalLen = 12 + 8 + jsonPadded + 8 + binPadded;
  const buf = new ArrayBuffer(totalLen);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);

  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  dv.setUint32(12, jsonPadded, true);
  dv.setUint32(16, 0x4e4f534a, true);
  u8.set(jsonBytes, 20);
  for (let i = 20 + jsonBytes.byteLength; i < 20 + jsonPadded; i += 1) u8[i] = 0x20;

  const binStart = 20 + jsonPadded;
  dv.setUint32(binStart, binPadded, true);
  dv.setUint32(binStart + 4, 0x004e4942, true);
  u8.set(posBytes, binStart + 8);
  u8.set(normBytes, binStart + 8 + posBytes.byteLength);
  u8.set(idxBytes, binStart + 8 + posBytes.byteLength + normBytes.byteLength);
  return buf;
}

function makeSolidImage(width, height, r, g, b, a = 255) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = a;
  }
  return { width, height, data };
}

test("bakeProjectiveColorsToGlb writes valid COLOR_0 and round-trips through parseGlb", () => {
  const cubeGlb = buildSyntheticCubeGlb();
  const frontRed = makeSolidImage(64, 64, 230, 30, 30);
  const backBlue = makeSolidImage(64, 64, 30, 50, 235);
  const rightGreen = makeSolidImage(64, 64, 30, 220, 40);

  const result = bakeProjectiveColorsToGlb(
    cubeGlb,
    { front: frontRed, back: backBlue, right: rightGreen },
    { frontAxis: "+z" }
  );

  assert.ok(result.glbBuffer instanceof ArrayBuffer);
  assert.equal(result.stats.totalVertices, 24);
  assert.equal(result.stats.chosenFrontAxis, "+z");
  assert.ok(result.stats.coloredVertices >= 12);
  assert.ok(result.stats.diffusedVertices >= 8); // top/bottom/left faces diffused seamlessly

  const parsed = parseGlb(result.glbBuffer);
  assert.equal(parsed.hasVertexColors, true);
  assert.equal(parsed.vertexCount, 24);
  const cols = parsed.primitives[0].colors;
  assert.ok(cols instanceof Float32Array);
  assert.equal(cols.length, 24 * 3);

  // Verify no NaNs or out-of-range values
  for (let i = 0; i < cols.length; i += 1) {
    assert.ok(Number.isFinite(cols[i]) && cols[i] >= 0 && cols[i] <= 1);
  }

  // +Z face (vertices 0..3) should be strongly red (R > G and R > B)
  assert.ok(cols[0] > 0.6 && cols[0] > cols[1] * 3 && cols[0] > cols[2] * 3);
  // -Z face (vertices 4..7) should be strongly blue (B > R and B > G)
  assert.ok(cols[4 * 3 + 2] > 0.6 && cols[4 * 3 + 2] > cols[4 * 3] * 3);
  // +X face (vertices 8..11) should be strongly green (G > R and G > B)
  assert.ok(cols[8 * 3 + 1] > 0.5 && cols[8 * 3 + 1] > cols[8 * 3] * 3);
});

test("bakeProjectiveColorsToGlb handles single-view white-background cutout and auto front axis", () => {
  const cubeGlb = buildSyntheticCubeGlb();
  // Create a 64x64 white-background cutout with a centered purple square
  const w = 64, h = 64;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const o = (y * w + x) * 4;
      const inside = x >= 16 && x < 48 && y >= 16 && y < 48;
      data[o] = inside ? 180 : 255;
      data[o + 1] = inside ? 40 : 255;
      data[o + 2] = inside ? 210 : 255;
      data[o + 3] = 255;
    }
  }

  const result = bakeProjectiveColorsToGlb(
    cubeGlb,
    { front: { width: w, height: h, data } },
    { frontAxis: "auto" }
  );

  assert.ok(["+z", "-z", "+x", "-x"].includes(result.stats.chosenFrontAxis));
  assert.equal(result.stats.coloredVertices + result.stats.diffusedVertices, 24);
  const parsed = parseGlb(result.glbBuffer);
  assert.equal(parsed.hasVertexColors, true);
  // Purple should have R > G and B > G on every vertex (after diffusion)
  const cols = parsed.primitives[0].colors;
  for (let v = 0; v < 24; v += 1) {
    assert.ok(cols[v * 3] > cols[v * 3 + 1], `vertex ${v} R should exceed G`);
    assert.ok(cols[v * 3 + 2] > cols[v * 3 + 1], `vertex ${v} B should exceed G`);
  }
});
