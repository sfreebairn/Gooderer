import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bakeProjectiveColorsToGlb, prepareViewImage } from "../glb-texture.js";
import { parseGlb } from "../glb-viewer.js";

const repoFile = (name) => readFileSync(new URL("../" + name, import.meta.url), "utf8");

// ---------------------------------------------------------------------------
// prepareViewImage: flat backgrounds of any color must be masked out
// ---------------------------------------------------------------------------

function makeImage(width, height, bg, subject, rect) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inside = x >= rect.x0 && x <= rect.x1 && y >= rect.y0 && y <= rect.y1;
      const c = inside ? subject : bg;
      const o = (y * width + x) * 4;
      data[o] = c[0];
      data[o + 1] = c[1];
      data[o + 2] = c[2];
      data[o + 3] = 255;
    }
  }
  return { width, height, data };
}

const SUBJECT_RECT = { x0: 20, y0: 12, x1: 43, y1: 51 };

for (const [label, bg] of [
  ["pure white", [255, 255, 255]],
  ["off-white (230)", [230, 230, 230]],
  ["mid gray", [128, 128, 128]],
  ["black", [0, 0, 0]],
  ["dark studio", [20, 18, 16]],
  ["flat blue", [40, 80, 200]],
]) {
  test("prepareViewImage masks a " + label + " flat background and finds the subject bbox", () => {
    const img = makeImage(64, 64, bg, [210, 40, 40], SUBJECT_RECT);
    const prep = prepareViewImage(img);
    assert.deepEqual(
      { x0: prep.bbox.x0, y0: prep.bbox.y0, x1: prep.bbox.x1, y1: prep.bbox.y1 },
      SUBJECT_RECT,
      label + " background should not expand the foreground bbox"
    );
    assert.equal(prep.alphaMask[0], 0, "corner background pixel should be masked");
    assert.equal(prep.alphaMask[32 * 64 + 32], 255, "subject pixel should stay foreground");
  });
}

test("prepareViewImage keeps a solid image that fills the whole frame", () => {
  const img = makeImage(32, 32, [230, 30, 30], [230, 30, 30], { x0: 0, y0: 0, x1: 31, y1: 31 });
  const prep = prepareViewImage(img);
  assert.equal(prep.alphaMask[0], 255);
  assert.deepEqual(
    { x0: prep.bbox.x0, y0: prep.bbox.y0, x1: prep.bbox.x1, y1: prep.bbox.y1 },
    { x0: 0, y0: 0, x1: 31, y1: 31 }
  );
});

test("prepareViewImage keeps enclosed background-colored details inside the subject", () => {
  const img = makeImage(64, 64, [0, 0, 0], [210, 40, 40], SUBJECT_RECT);
  for (let y = 30; y <= 33; y += 1) {
    for (let x = 30; x <= 33; x += 1) {
      const o = (y * 64 + x) * 4;
      img.data[o] = 0; img.data[o + 1] = 0; img.data[o + 2] = 0;
    }
  }
  const prep = prepareViewImage(img);
  assert.equal(prep.alphaMask[31 * 64 + 31], 255, "enclosed dark detail inside the subject is not background");
});

// ---------------------------------------------------------------------------
// Baking: background color must not bleed onto the mesh as blotches
// ---------------------------------------------------------------------------

function buildSphereGlb(nu = 48, nv = 24) {
  const pos = [];
  const idx = [];
  for (let j = 0; j <= nv; j += 1) {
    const t = (Math.PI * j) / nv;
    for (let i = 0; i <= nu; i += 1) {
      const p = (2 * Math.PI * i) / nu;
      pos.push(Math.sin(t) * Math.sin(p), Math.cos(t), Math.sin(t) * Math.cos(p));
    }
  }
  for (let j = 0; j < nv; j += 1) {
    for (let i = 0; i < nu; i += 1) {
      const a = j * (nu + 1) + i;
      const b = a + nu + 1;
      // Reversed order gives outward winding for this parameterization.
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const positions = new Float32Array(pos);
  const indices = new Uint32Array(idx);
  const pb = new Uint8Array(positions.buffer);
  const ib = new Uint8Array(indices.buffer);
  const binPadded = (pb.length + ib.length + 3) & ~3;
  const gltf = {
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: binPadded }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: pb.length, target: 34962 },
      { buffer: 0, byteOffset: pb.length, byteLength: ib.length, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: positions.length / 3, type: "VEC3" },
      { bufferView: 1, componentType: 5125, count: indices.length, type: "SCALAR" },
    ],
  };
  const jb = new TextEncoder().encode(JSON.stringify(gltf));
  const jp = (jb.length + 3) & ~3;
  const total = 12 + 8 + jp + 8 + binPadded;
  const buf = new ArrayBuffer(total);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
  dv.setUint32(12, jp, true); dv.setUint32(16, 0x4e4f534a, true);
  u8.set(jb, 20);
  for (let i = 20 + jb.length; i < 20 + jp; i += 1) u8[i] = 0x20;
  const bs = 20 + jp;
  dv.setUint32(bs, binPadded, true); dv.setUint32(bs + 4, 0x004e4942, true);
  u8.set(pb, bs + 8); u8.set(ib, bs + 8 + pb.length);
  return buf;
}

// Front image: flat background + centered disc split into quadrants
// (top-left red, top-right green, bottom-left yellow, bottom-right blue).
function quadrantDiscImage(bg, size = 128) {
  const data = new Uint8ClampedArray(size * size * 4);
  const c = size / 2;
  const radius = size * 0.36;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let col = bg;
      if (Math.hypot(x + 0.5 - c, y + 0.5 - c) < radius) {
        col = y < c ? (x < c ? [220, 30, 30] : [30, 200, 40]) : (x < c ? [230, 210, 30] : [30, 40, 220]);
      }
      const o = (y * size + x) * 4;
      data[o] = col[0]; data[o + 1] = col[1]; data[o + 2] = col[2]; data[o + 3] = 255;
    }
  }
  return { width: size, height: size, data };
}

function bakeSphere(bg) {
  const result = bakeProjectiveColorsToGlb(buildSphereGlb(), { front: quadrantDiscImage(bg) }, { frontAxis: "+z" });
  const parsed = parseGlb(result.glbBuffer);
  return { colors: parsed.primitives[0].colors, positions: parsed.primitives[0].positions };
}

for (const [label, bg] of [["white", [255, 255, 255]], ["gray", [128, 128, 128]], ["off-white", [230, 230, 230]], ["black", [0, 0, 0]]]) {
  test("bakeProjectiveColorsToGlb ignores a " + label + " background instead of painting blotches", () => {
    const { colors, positions } = bakeSphere(bg);
    let checked = 0;
    for (let i = 0; i < positions.length / 3; i += 1) {
      const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
      if (z < 0.35) continue; // front-facing only
      if (Math.abs(x) < 0.12 || Math.abs(y) < 0.12) continue; // quadrant seams blend colors
      const r = colors[i * 3], g = colors[i * 3 + 1], b = colors[i * 3 + 2];
      const where = label + " bg, vertex (" + x.toFixed(2) + ", " + y.toFixed(2) + ") color [" +
        r.toFixed(2) + ", " + g.toFixed(2) + ", " + b.toFixed(2) + "]";
      // Background gray/white/black is unsaturated; the quadrant colors are saturated.
      assert.ok(Math.max(r, g, b) - Math.min(r, g, b) > 0.15, where + " looks like background");
      // Quadrant placement: +X is image right, +Y is image top.
      if (Math.abs(x) > 0.2 && Math.abs(y) > 0.2) {
        if (y > 0 && x < 0) assert.ok(r > g && r > b, where + ": top-left should be red");
        if (y > 0 && x > 0) assert.ok(g > r && g > b, where + ": top-right should be green");
        if (y < 0 && x < 0) assert.ok(r > b && g > b, where + ": bottom-left should be yellow");
        if (y < 0 && x > 0) assert.ok(b > r && b > g, where + ": bottom-right should be blue");
      }
      checked += 1;
    }
    assert.ok(checked > 50, "expected many front vertices");
  });
}

// ---------------------------------------------------------------------------
// UI: turntable-to-video controls removed, LTX pacing defaults to Continuous
// ---------------------------------------------------------------------------

test("3D viewer keeps capture/paint controls and drops turntable-to-video controls", () => {
  const html = repoFile("index.html");
  const app = repoFile("app.js");
  for (const id of ["viewer3d-capture-btn", "viewer3d-frames-bg", "c3d-load-glb-btn", "viewer3d-apply-color-btn", "viewer3d-front-axis", "viewer3d-shading-btn", "viewer3d-spin-btn", "viewer3d-canvas"]) {
    assert.ok(html.includes('id="' + id + '"'), "expected #" + id + " to remain");
  }
  for (const id of ["viewer3d-turntable-btn", "viewer3d-ltx-guide-btn", "viewer3d-turntable-count", "viewer3d-turntable-sweep", "viewer3d-frames-replace"]) {
    assert.ok(!html.includes(id), "expected #" + id + " to be removed from index.html");
    assert.ok(!app.includes(id), "expected #" + id + " to be removed from app.js");
  }
  assert.ok(!/Render turntable to Video|Send 3D guide to LTX/.test(html));
});

test("LTX pacing defaults to Continuous on load and whenever LTX is selected", () => {
  const html = repoFile("index.html");
  const app = repoFile("app.js");
  assert.match(html, /<option value="continuous" selected>/);
  assert.match(html, /<option value="pairs">/);
  assert.ok(!app.includes("gooderer.aiMotionPacing"), "stored pacing must not override the Continuous default");
  assert.match(app, /interpolationInput\.value === "ltxv" && aiMotionPacingInput\) \{\s*aiMotionPacingInput\.value = "continuous";/);
});
