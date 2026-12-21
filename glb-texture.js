// Zero-dependency, 100% offline multi-view projective color baking onto glTF 2.0 (.glb).
// Projects 1–4 orthographic character views (front, back, left, right) onto mesh vertices
// with per-view Z-buffer visibility, normal-weighted blending, and edge-graph seam diffusion.

const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a; // "JSON"
const CHUNK_BIN = 0x004e4942; // "BIN\0"

const COMPONENT_SIZE = {
  5120: 1, // BYTE
  5121: 1, // UNSIGNED_BYTE
  5122: 2, // SHORT
  5123: 2, // UNSIGNED_SHORT
  5125: 4, // UNSIGNED_INT
  5126: 4, // FLOAT
};

const TYPE_COMPONENTS = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
};

function mat4Identity() {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);
}

function mat4Multiply(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c += 1) {
    for (let r = 0; r < 4; r += 1) {
      out[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function mat4FromTRS(t = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1]) {
  const [x, y, z, w] = q;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  const [sx, sy, sz] = s;
  return new Float32Array([
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    t[0], t[1], t[2], 1,
  ]);
}

function readComponent(view, offset, componentType, normalized) {
  switch (componentType) {
    case 5120: {
      const v = view.getInt8(offset);
      return normalized ? Math.max(v / 127, -1) : v;
    }
    case 5121: {
      const v = view.getUint8(offset);
      return normalized ? v / 255 : v;
    }
    case 5122: {
      const v = view.getInt16(offset, true);
      return normalized ? Math.max(v / 32767, -1) : v;
    }
    case 5123: {
      const v = view.getUint16(offset, true);
      return normalized ? v / 65535 : v;
    }
    case 5125:
      return view.getUint32(offset, true);
    case 5126:
      return view.getFloat32(offset, true);
    default:
      throw new Error(`Unsupported glTF componentType: ${componentType}`);
  }
}

function readAccessor(gltf, binBytes, accessorIndex) {
  const acc = gltf.accessors?.[accessorIndex];
  if (!acc) throw new Error(`Missing glTF accessor ${accessorIndex}`);
  const numComp = TYPE_COMPONENTS[acc.type];
  const compSize = COMPONENT_SIZE[acc.componentType];
  if (!numComp || !compSize) {
    throw new Error(`Unsupported accessor format: ${acc.type} / ${acc.componentType}`);
  }
  const count = acc.count || 0;
  const isUnsignedIntScalar =
    (acc.componentType === 5125 || acc.componentType === 5123 || acc.componentType === 5121) &&
    acc.type === "SCALAR" &&
    !acc.normalized;
  const out = isUnsignedIntScalar ? new Uint32Array(count) : new Float32Array(count * numComp);
  if (acc.bufferView === undefined) return out;
  const bv = gltf.bufferViews?.[acc.bufferView];
  if (!bv || !binBytes) throw new Error(`Missing glTF bufferView ${acc.bufferView}`);

  const baseOffset = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const stride = bv.byteStride || numComp * compSize;
  const view = new DataView(binBytes.buffer, binBytes.byteOffset, binBytes.byteLength);
  for (let i = 0; i < count; i += 1) {
    const elemStart = baseOffset + i * stride;
    for (let c = 0; c < numComp; c += 1) {
      out[i * numComp + c] = readComponent(view, elemStart + c * compSize, acc.componentType, Boolean(acc.normalized));
    }
  }
  return out;
}

function computeSmoothNormals(positions, indices) {
  const normals = new Float32Array(positions.length);
  const triCount = Math.floor(indices.length / 3);
  for (let t = 0; t < triCount; t += 1) {
    const i0 = indices[t * 3] * 3;
    const i1 = indices[t * 3 + 1] * 3;
    const i2 = indices[t * 3 + 2] * 3;
    const ax = positions[i1] - positions[i0];
    const ay = positions[i1 + 1] - positions[i0 + 1];
    const az = positions[i1 + 2] - positions[i0 + 2];
    const bx = positions[i2] - positions[i0];
    const by = positions[i2 + 1] - positions[i0 + 1];
    const bz = positions[i2 + 2] - positions[i0 + 2];
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    normals[i0] += nx; normals[i0 + 1] += ny; normals[i0 + 2] += nz;
    normals[i1] += nx; normals[i1 + 1] += ny; normals[i1 + 2] += nz;
    normals[i2] += nx; normals[i2 + 1] += ny; normals[i2 + 2] += nz;
  }
  for (let i = 0; i < normals.length; i += 3) {
    const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
    if (len > 1e-8) {
      normals[i] /= len;
      normals[i + 1] /= len;
      normals[i + 2] /= len;
    } else {
      normals[i + 1] = 1;
    }
  }
  return normals;
}

function transformPositionsAndNormals(positions, normals, matrix) {
  const outPos = new Float32Array(positions.length);
  const outNorm = normals ? new Float32Array(normals.length) : null;
  const m = matrix;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    outPos[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
    outPos[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    outPos[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    if (outNorm) {
      const nx = normals[i], ny = normals[i + 1], nz = normals[i + 2];
      let tx = m[0] * nx + m[4] * ny + m[8] * nz;
      let ty = m[1] * nx + m[5] * ny + m[9] * nz;
      let tz = m[2] * nx + m[6] * ny + m[10] * nz;
      const len = Math.hypot(tx, ty, tz) || 1;
      outNorm[i] = tx / len;
      outNorm[i + 1] = ty / len;
      outNorm[i + 2] = tz / len;
    }
  }
  return { positions: outPos, normals: outNorm };
}

function srgbToLinear(c) {
  const v = Math.max(0, Math.min(1, c));
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

/**
 * Normalize a view image (Canvas, OffscreenCanvas, ImageData, or {width, height, data})
 * into an RGBA buffer plus an effective foreground alpha mask and tight bounding box.
 * Supports both transparent PNGs and white/uniform-background cutouts (like Step 1 cutouts).
 */
export function prepareViewImage(source, minAlpha = 16) {
  if (!source) return null;
  let width = 0;
  let height = 0;
  let data = null;

  if (typeof source.getContext === "function") {
    width = source.width;
    height = source.height;
    const ctx = source.getContext("2d", { willReadFrequently: true });
    data = ctx.getImageData(0, 0, width, height).data;
  } else if (source.data && source.width && source.height) {
    width = source.width;
    height = source.height;
    data = source.data;
  } else {
    return null;
  }

  if (width <= 0 || height <= 0 || !data || data.length < width * height * 4) {
    return null;
  }

  const pixelCount = width * height;
  const alphaMask = new Uint8Array(pixelCount);

  // Check if the image already has meaningful alpha transparency
  let transparentCount = 0;
  for (let i = 0; i < pixelCount; i += 1) {
    const a = data[i * 4 + 3];
    alphaMask[i] = a;
    if (a < 245) transparentCount += 1;
  }

  // If the image is fully opaque (e.g. Step 1 white-background cutout, or an
  // original photo/JPEG on a flat background), estimate the background color
  // from the border pixels and flood-fill matching pixels connected to the
  // border away. Previously only near-white (>= 236) backgrounds were removed,
  // so gray, off-white, black, or colored flat backgrounds were projected onto
  // the mesh as gray/white/black blotches and inflated the foreground bbox.
  if (transparentCount < pixelCount * 0.005) {
    const borderIdx = [];
    for (let x = 0; x < width; x += 1) {
      borderIdx.push(x);
      if (height > 1) borderIdx.push((height - 1) * width + x);
    }
    for (let y = 1; y < height - 1; y += 1) {
      borderIdx.push(y * width);
      if (width > 1) borderIdx.push(y * width + width - 1);
    }

    // Background color = per-channel median of the border pixels.
    const bg = [0, 1, 2].map((c) => {
      const vals = borderIdx.map((idx) => data[idx * 4 + c]).sort((a, b) => a - b);
      return vals.length ? vals[Math.floor(vals.length / 2)] : 255;
    });
    const tolerance = 22;
    const isBg = (idx) => {
      const o = idx * 4;
      return Math.abs(data[o] - bg[0]) <= tolerance &&
        Math.abs(data[o + 1] - bg[1]) <= tolerance &&
        Math.abs(data[o + 2] - bg[2]) <= tolerance;
    };
    let matchingBorder = 0;
    for (const idx of borderIdx) if (isBg(idx)) matchingBorder += 1;

    // Only treat it as a flat background when most border pixels agree.
    if (borderIdx.length > 0 && matchingBorder / borderIdx.length >= 0.6) {
      const visited = new Uint8Array(pixelCount);
      const queue = new Int32Array(pixelCount);
      let qHead = 0;
      let qTail = 0;
      for (const idx of borderIdx) {
        if (!visited[idx] && isBg(idx)) {
          visited[idx] = 1;
          alphaMask[idx] = 0;
          queue[qTail++] = idx;
        }
      }
      while (qHead < qTail) {
        const idx = queue[qHead++];
        const x = idx % width;
        const y = (idx - x) / width;
        const neighbors = [];
        if (x > 0) neighbors.push(idx - 1);
        if (x + 1 < width) neighbors.push(idx + 1);
        if (y > 0) neighbors.push(idx - width);
        if (y + 1 < height) neighbors.push(idx + width);
        for (const n of neighbors) {
          if (!visited[n] && isBg(n)) {
            visited[n] = 1;
            alphaMask[n] = 0;
            queue[qTail++] = n;
          }
        }
      }
    }
  }

  // A flat image whose subject fills the whole frame (e.g. a solid-color test
  // image) has border pixels equal to the subject. If the flood fill removed
  // nearly everything, there was no real background: keep every pixel.
  let foregroundCount = 0;
  for (let i = 0; i < pixelCount; i += 1) {
    if (alphaMask[i] >= minAlpha) foregroundCount += 1;
  }
  if (foregroundCount < pixelCount * 0.01) {
    for (let i = 0; i < pixelCount; i += 1) alphaMask[i] = data[i * 4 + 3];
  }

  let bx0 = width, by0 = height, bx1 = -1, by1 = -1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      if (alphaMask[row + x] >= minAlpha) {
        if (x < bx0) bx0 = x;
        if (x > bx1) bx1 = x;
        if (y < by0) by0 = y;
        if (y > by1) by1 = y;
      }
    }
  }

  if (bx1 < bx0 || by1 < by0) {
    bx0 = 0; by0 = 0; bx1 = width - 1; by1 = height - 1;
  }

  return {
    width,
    height,
    data,
    alphaMask,
    bbox: { x0: bx0, y0: by0, x1: bx1, y1: by1, w: bx1 - bx0 + 1, h: by1 - by0 + 1 },
  };
}

function getFrontBasis(axis) {
  switch (axis) {
    case "-z":
      return { right: [-1, 0, 0], up: [0, 1, 0], viewDir: [0, 0, -1] };
    case "+x":
      return { right: [0, 0, -1], up: [0, 1, 0], viewDir: [1, 0, 0] };
    case "-x":
      return { right: [0, 0, 1], up: [0, 1, 0], viewDir: [-1, 0, 0] };
    case "+z":
    default:
      return { right: [1, 0, 0], up: [0, 1, 0], viewDir: [0, 0, 1] };
  }
}

function getViewBasesForFrontAxis(frontAxis) {
  const f = getFrontBasis(frontAxis);
  const r = f.right;
  const u = f.up;
  const v = f.viewDir;
  return {
    front: { right: r, up: u, viewDir: v },
    back: { right: [-r[0], -r[1], -r[2]], up: u, viewDir: [-v[0], -v[1], -v[2]] },
    right: { right: [-v[0], -v[1], -v[2]], up: u, viewDir: r },
    left: { right: v, up: u, viewDir: [-r[0], -r[1], -r[2]] },
  };
}

function dot3(ax, ay, az, b) {
  return ax * b[0] + ay * b[1] + az * b[2];
}

function computeProjectedBounds(primEntries, basis) {
  let uMin = Infinity, uMax = -Infinity;
  let vMin = Infinity, vMax = -Infinity;
  let dMin = Infinity, dMax = -Infinity;

  for (const entry of primEntries) {
    const pos = entry.positions;
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i], y = pos[i + 1], z = pos[i + 2];
      const u = dot3(x, y, z, basis.right);
      const v = dot3(x, y, z, basis.up);
      const d = dot3(x, y, z, basis.viewDir);
      if (u < uMin) uMin = u;
      if (u > uMax) uMax = u;
      if (v < vMin) vMin = v;
      if (v > vMax) vMax = v;
      if (d < dMin) dMin = d;
      if (d > dMax) dMax = d;
    }
  }
  return {
    uMin, uMax, uSpan: Math.max(uMax - uMin, 1e-5),
    vMin, vMax, vSpan: Math.max(vMax - vMin, 1e-5),
    dMin, dMax, dSpan: Math.max(dMax - dMin, 1e-5),
  };
}

/**
 * Rasterize all mesh triangles into an orthographic Z-buffer (storing maximum depth,
 * where larger depth = closer to camera along basis.viewDir).
 */
function rasterizeDepthBuffer(primEntries, basis, projBounds, size = 320, pad = 4) {
  const zBuf = new Float32Array(size * size);
  zBuf.fill(-Infinity);

  const usable = size - 1 - pad * 2;
  const maxSpan = Math.max(projBounds.uSpan, projBounds.vSpan, 1e-5);
  const scale = usable / maxSpan;
  const uCenter = (projBounds.uMin + projBounds.uMax) * 0.5;
  const vCenter = (projBounds.vMin + projBounds.vMax) * 0.5;
  const half = (size - 1) * 0.5;

  const toScreenX = (u) => half + (u - uCenter) * scale;
  const toScreenY = (v) => half - (v - vCenter) * scale;

  for (const entry of primEntries) {
    const pos = entry.positions;
    const idx = entry.indices;
    const triCount = Math.floor(idx.length / 3);

    for (let t = 0; t < triCount; t += 1) {
      const i0 = idx[t * 3] * 3;
      const i1 = idx[t * 3 + 1] * 3;
      const i2 = idx[t * 3 + 2] * 3;

      const x0 = toScreenX(dot3(pos[i0], pos[i0 + 1], pos[i0 + 2], basis.right));
      const y0 = toScreenY(dot3(pos[i0], pos[i0 + 1], pos[i0 + 2], basis.up));
      const z0 = dot3(pos[i0], pos[i0 + 1], pos[i0 + 2], basis.viewDir);

      const x1 = toScreenX(dot3(pos[i1], pos[i1 + 1], pos[i1 + 2], basis.right));
      const y1 = toScreenY(dot3(pos[i1], pos[i1 + 1], pos[i1 + 2], basis.up));
      const z1 = dot3(pos[i1], pos[i1 + 1], pos[i1 + 2], basis.viewDir);

      const x2 = toScreenX(dot3(pos[i2], pos[i2 + 1], pos[i2 + 2], basis.right));
      const y2 = toScreenY(dot3(pos[i2], pos[i2 + 1], pos[i2 + 2], basis.up));
      const z2 = dot3(pos[i2], pos[i2 + 1], pos[i2 + 2], basis.viewDir);

      const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
      const maxX = Math.min(size - 1, Math.ceil(Math.max(x0, x1, x2)));
      const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
      const maxY = Math.min(size - 1, Math.ceil(Math.max(y0, y1, y2)));

      const denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
      if (Math.abs(denom) < 1e-6) continue;
      const invDenom = 1 / denom;

      for (let py = minY; py <= maxY; py += 1) {
        const sy = py + 0.5;
        const row = py * size;
        for (let px = minX; px <= maxX; px += 1) {
          const sx = px + 0.5;
          const w0 = ((y1 - y2) * (sx - x2) + (x2 - x1) * (sy - y2)) * invDenom;
          if (w0 < -1e-4) continue;
          const w1 = ((y2 - y0) * (sx - x2) + (x0 - x2) * (sy - y2)) * invDenom;
          if (w1 < -1e-4) continue;
          const w2 = 1 - w0 - w1;
          if (w2 < -1e-4) continue;
          const depth = w0 * z0 + w1 * z1 + w2 * z2;
          if (depth > zBuf[row + px]) {
            zBuf[row + px] = depth;
          }
        }
      }
    }
  }

  return { zBuf, size, scale, uCenter, vCenter, half };
}

/**
 * Choose which front axis (+z, -z, +x, -x) best matches the Front cutout's silhouette via IoU.
 */
export function selectBestFrontAxis(primEntries, frontView, minAlpha = 16) {
  if (!frontView) return "+z";
  const gridSize = 96;
  const pad = 4;
  const usable = gridSize - 1 - pad * 2;
  const half = (gridSize - 1) * 0.5;

  // Rasterize frontView foreground mask into gridSize x gridSize preserving aspect ratio
  const imgMask = new Uint8Array(gridSize * gridSize);
  const { bbox, width, alphaMask } = frontView;
  const imgMaxSpan = Math.max(bbox.w, bbox.h, 1);
  const imgCx = (bbox.x0 + bbox.x1) * 0.5;
  const imgCy = (bbox.y0 + bbox.y1) * 0.5;

  for (let gy = 0; gy < gridSize; gy += 1) {
    const iy = Math.round(imgCy + ((gy - half) / usable) * imgMaxSpan);
    if (iy < 0 || iy >= frontView.height) continue;
    const rowOffset = iy * width;
    for (let gx = 0; gx < gridSize; gx += 1) {
      const ix = Math.round(imgCx + ((gx - half) / usable) * imgMaxSpan);
      if (ix < 0 || ix >= width) continue;
      if (alphaMask[rowOffset + ix] >= minAlpha) {
        imgMask[gy * gridSize + gx] = 1;
      }
    }
  }

  const candidates = ["+z", "-z", "+x", "-x"];
  let bestAxis = "+z";
  let bestIoU = -1;

  for (const axis of candidates) {
    const basis = getFrontBasis(axis);
    const bounds = computeProjectedBounds(primEntries, basis);
    const { zBuf } = rasterizeDepthBuffer(primEntries, basis, bounds, gridSize, pad);
    let intersection = 0;
    let union = 0;
    for (let i = 0; i < gridSize * gridSize; i += 1) {
      const m = zBuf[i] > -Infinity ? 1 : 0;
      const im = imgMask[i];
      if (m && im) intersection += 1;
      if (m || im) union += 1;
    }
    const iou = union > 0 ? intersection / union : 0;
    if (iou > bestIoU + 1e-6) {
      bestIoU = iou;
      bestAxis = axis;
    }
  }

  return bestAxis;
}

function sampleViewBilinear(view, fx, fy) {
  const { width, height, data, alphaMask } = view;
  const x = Math.max(0, Math.min(width - 1, fx));
  const y = Math.max(0, Math.min(height - 1, fy));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const tx = x - x0;
  const ty = y - y0;

  const w00 = (1 - tx) * (1 - ty);
  const w10 = tx * (1 - ty);
  const w01 = (1 - tx) * ty;
  const w11 = tx * ty;

  const i00 = y0 * width + x0;
  const i10 = y0 * width + x1;
  const i01 = y1 * width + x0;
  const i11 = y1 * width + x1;

  const a00 = alphaMask[i00], a10 = alphaMask[i10], a01 = alphaMask[i01], a11 = alphaMask[i11];
  const alpha = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;

  // Weight color samples by their pixel alpha so transparent borders don't bleed white/black
  const cw00 = w00 * a00;
  const cw10 = w10 * a10;
  const cw01 = w01 * a01;
  const cw11 = w11 * a11;
  const cwSum = cw00 + cw10 + cw01 + cw11;
  if (cwSum <= 1e-6) {
    return { r: 0, g: 0, b: 0, alpha: 0 };
  }

  const o00 = i00 * 4, o10 = i10 * 4, o01 = i01 * 4, o11 = i11 * 4;
  const r = (data[o00] * cw00 + data[o10] * cw10 + data[o01] * cw01 + data[o11] * cw11) / (cwSum * 255);
  const g = (data[o00 + 1] * cw00 + data[o10 + 1] * cw10 + data[o01 + 1] * cw01 + data[o11 + 1] * cw11) / (cwSum * 255);
  const b = (data[o00 + 2] * cw00 + data[o10 + 2] * cw10 + data[o01 + 2] * cw01 + data[o11 + 2] * cw11) / (cwSum * 255);
  return { r, g, b, alpha };
}

function pad4(n) {
  return (n + 3) & ~3;
}

/**
 * Bake multi-view projective vertex colors (COLOR_0) onto a glTF 2.0 binary (.glb).
 *
 * @param {ArrayBuffer | Uint8Array} glbArrayBuffer
 * @param {{ front?: any, back?: any, left?: any, right?: any }} views
 * @param {{ frontAxis?: "auto"|"+z"|"-z"|"+x"|"-x", featherPower?: number, minAlpha?: number, zBufferSize?: number }} [options]
 */
export function bakeProjectiveColorsToGlb(glbArrayBuffer, views = {}, options = {}) {
  const bytes = glbArrayBuffer instanceof ArrayBuffer
    ? new Uint8Array(glbArrayBuffer)
    : new Uint8Array(glbArrayBuffer.buffer, glbArrayBuffer.byteOffset, glbArrayBuffer.byteLength);

  if (bytes.byteLength < 20) {
    throw new Error("GLB file is too small.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  const version = view.getUint32(4, true);
  const totalLength = view.getUint32(8, true);
  if (magic !== GLB_MAGIC || version !== 2) {
    throw new Error("Not a valid glTF 2.0 binary (.glb) file.");
  }

  let offset = 12;
  let gltf = null;
  let binBytes = new Uint8Array(0);
  const maxOffset = Math.min(bytes.byteLength, totalLength);

  while (offset + 8 <= maxOffset) {
    const chunkLen = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    const chunkStart = offset + 8;
    const chunkEnd = chunkStart + chunkLen;
    if (chunkEnd > bytes.byteLength) break;
    if (chunkType === CHUNK_JSON) {
      const jsonText = new TextDecoder("utf-8").decode(bytes.subarray(chunkStart, chunkEnd));
      gltf = JSON.parse(jsonText);
    } else if (chunkType === CHUNK_BIN) {
      binBytes = bytes.subarray(chunkStart, chunkEnd);
    }
    offset = chunkEnd;
  }

  if (!gltf) throw new Error("GLB is missing its JSON chunk.");

  const minAlpha = Number.isFinite(options.minAlpha) ? options.minAlpha : 16;
  const featherPower = Number.isFinite(options.featherPower) ? options.featherPower : 2.5;
  const zBufferSize = Math.max(96, Math.min(512, Number(options.zBufferSize) || 320));

  const preparedViews = {};
  const usedViews = [];
  for (const name of ["front", "back", "left", "right"]) {
    if (!views?.[name]) continue;
    const prep = prepareViewImage(views[name], minAlpha);
    if (prep) {
      preparedViews[name] = prep;
      usedViews.push(name);
    }
  }
  if (!usedViews.length) {
    throw new Error("Add at least one view image (such as Front) before applying photo colors.");
  }

  // Collect mesh primitives in world space, preserving glTF mesh/prim references.
  const meshNodes = [];
  const walkNode = (nodeIdx, parentMatrix) => {
    const node = gltf.nodes?.[nodeIdx];
    if (!node) return;
    const local = Array.isArray(node.matrix) && node.matrix.length === 16
      ? new Float32Array(node.matrix)
      : mat4FromTRS(node.translation, node.rotation, node.scale);
    const world = mat4Multiply(parentMatrix, local);
    if (node.mesh !== undefined) {
      meshNodes.push({ meshIndex: node.mesh, matrix: world });
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) walkNode(child, world);
    }
  };

  const sceneIdx = gltf.scene ?? 0;
  const rootNodes = gltf.scenes?.[sceneIdx]?.nodes;
  if (Array.isArray(rootNodes) && rootNodes.length) {
    for (const rootIdx of rootNodes) walkNode(rootIdx, mat4Identity());
  } else if (Array.isArray(gltf.meshes)) {
    for (let i = 0; i < gltf.meshes.length; i += 1) {
      meshNodes.push({ meshIndex: i, matrix: mat4Identity() });
    }
  }

  const primEntries = [];
  let totalVertices = 0;
  const seenPrims = new Set();

  for (const { meshIndex, matrix } of meshNodes) {
    const mesh = gltf.meshes?.[meshIndex];
    if (!mesh || !Array.isArray(mesh.primitives)) continue;
    for (let primIndex = 0; primIndex < mesh.primitives.length; primIndex += 1) {
      const prim = mesh.primitives[primIndex];
      const primKey = `${meshIndex}:${primIndex}`;
      if (seenPrims.has(primKey)) continue;
      if (prim.mode !== undefined && prim.mode !== 4) continue;
      if (prim.attributes?.POSITION === undefined) continue;
      seenPrims.add(primKey);

      const rawPos = readAccessor(gltf, binBytes, prim.attributes.POSITION);
      const rawNorm = prim.attributes.NORMAL !== undefined
        ? readAccessor(gltf, binBytes, prim.attributes.NORMAL)
        : null;
      const { positions, normals: transformedNorm } = transformPositionsAndNormals(rawPos, rawNorm, matrix);
      const vertCount = Math.floor(positions.length / 3);
      let indices;
      if (prim.indices !== undefined) {
        const idxData = readAccessor(gltf, binBytes, prim.indices);
        indices = idxData instanceof Uint32Array ? idxData : Uint32Array.from(idxData);
      } else {
        indices = new Uint32Array(vertCount);
        for (let i = 0; i < vertCount; i += 1) indices[i] = i;
      }
      const normals = transformedNorm || computeSmoothNormals(positions, indices);

      primEntries.push({
        meshIndex,
        primIndex,
        prim,
        positions,
        normals,
        indices,
        vertCount,
        globalStart: totalVertices,
      });
      totalVertices += vertCount;
    }
  }

  if (!primEntries.length || totalVertices === 0) {
    throw new Error("GLB contains no renderable triangle geometry.");
  }

  const requestedAxis = options.frontAxis || "auto";
  const chosenFrontAxis = requestedAxis === "auto"
    ? selectBestFrontAxis(primEntries, preparedViews.front, minAlpha)
    : requestedAxis;

  const viewBases = getViewBasesForFrontAxis(chosenFrontAxis);

  // Build per-view projection & Z-buffer data
  const activeProjections = [];
  for (const name of usedViews) {
    const basis = viewBases[name];
    const vImg = preparedViews[name];
    const projBounds = computeProjectedBounds(primEntries, basis);
    const depthData = rasterizeDepthBuffer(primEntries, basis, projBounds, zBufferSize, 4);

    // Align mesh projected bounds to view foreground bounding box preserving aspect ratio
    const meshAspect = projBounds.uSpan / projBounds.vSpan;
    const imgAspect = vImg.bbox.w / Math.max(1, vImg.bbox.h);
    let fitW = vImg.bbox.w;
    let fitH = vImg.bbox.h;
    if (meshAspect > imgAspect) {
      fitH = fitW / meshAspect;
    } else {
      fitW = fitH * meshAspect;
    }
    const imgCx = (vImg.bbox.x0 + vImg.bbox.x1) * 0.5;
    const imgCy = (vImg.bbox.y0 + vImg.bbox.y1) * 0.5;

    activeProjections.push({
      name,
      basis,
      vImg,
      projBounds,
      depthData,
      imgCx,
      imgCy,
      fitW,
      fitH,
      uCenter: (projBounds.uMin + projBounds.uMax) * 0.5,
      vCenter: (projBounds.vMin + projBounds.vMax) * 0.5,
      depthEps: projBounds.dSpan * 0.018,
    });
  }

  // Project & blend colors for every vertex
  const colors = new Float32Array(totalVertices * 3);
  const colored = new Uint8Array(totalVertices);
  let coloredVertices = 0;

  for (const entry of primEntries) {
    const { positions, normals, vertCount, globalStart } = entry;
    for (let i = 0; i < vertCount; i += 1) {
      const pi = i * 3;
      const x = positions[pi], y = positions[pi + 1], z = positions[pi + 2];
      const nx = normals[pi], ny = normals[pi + 1], nz = normals[pi + 2];

      let rSum = 0, gSum = 0, bSum = 0, wSum = 0;

      for (const proj of activeProjections) {
        const ndotv = dot3(nx, ny, nz, proj.basis.viewDir);
        if (ndotv <= 0.04) continue;

        const u = dot3(x, y, z, proj.basis.right);
        const v = dot3(x, y, z, proj.basis.up);
        const d = dot3(x, y, z, proj.basis.viewDir);

        // Z-buffer visibility check (check 3x3 neighborhood max depth to avoid grazing edge false-occlusion)
        const dd = proj.depthData;
        const sx = Math.round(dd.half + (u - dd.uCenter) * dd.scale);
        const sy = Math.round(dd.half - (v - dd.vCenter) * dd.scale);
        if (sx < 0 || sx >= dd.size || sy < 0 || sy >= dd.size) continue;

        let zNearest = dd.zBuf[sy * dd.size + sx];
        if (d < zNearest - proj.depthEps) {
          // Check immediate neighbors for silhouette grazing vertices
          let visibleNeighbor = false;
          for (let oy = -1; oy <= 1 && !visibleNeighbor; oy += 1) {
            const nyIdx = sy + oy;
            if (nyIdx < 0 || nyIdx >= dd.size) continue;
            for (let ox = -1; ox <= 1; ox += 1) {
              const nxIdx = sx + ox;
              if (nxIdx < 0 || nxIdx >= dd.size) continue;
              const zd = dd.zBuf[nyIdx * dd.size + nxIdx];
              if (zd === -Infinity || d >= zd - proj.depthEps) {
                visibleNeighbor = true;
                break;
              }
            }
          }
          if (!visibleNeighbor) continue;
        }

        // Map (u, v) into the view's foreground bounding box
        const nu = (u - proj.uCenter) / proj.projBounds.uSpan; // [-0.5, 0.5]
        const nv = (v - proj.vCenter) / proj.projBounds.vSpan; // [-0.5, 0.5]
        const imgX = proj.imgCx + nu * proj.fitW;
        const imgY = proj.imgCy - nv * proj.fitH;

        const sample = sampleViewBilinear(proj.vImg, imgX, imgY);
        if (sample.alpha < minAlpha) continue;

        const weight = Math.pow(ndotv, featherPower) * (sample.alpha / 255);
        rSum += srgbToLinear(sample.r) * weight;
        gSum += srgbToLinear(sample.g) * weight;
        bSum += srgbToLinear(sample.b) * weight;
        wSum += weight;
      }

      const gi = globalStart + i;
      if (wSum > 1e-6) {
        colors[gi * 3] = Math.max(0, Math.min(1, rSum / wSum));
        colors[gi * 3 + 1] = Math.max(0, Math.min(1, gSum / wSum));
        colors[gi * 3 + 2] = Math.max(0, Math.min(1, bSum / wSum));
        colored[gi] = 1;
        coloredVertices += 1;
      }
    }
  }

  // Seam / crevice diffusion across triangle adjacency + spatially coincident vertices
  let diffusedVertices = 0;
  if (coloredVertices < totalVertices) {
    const adj = Array.from({ length: totalVertices }, () => []);
    for (const entry of primEntries) {
      const { indices, globalStart } = entry;
      const triCount = Math.floor(indices.length / 3);
      for (let t = 0; t < triCount; t += 1) {
        const a = globalStart + indices[t * 3];
        const b = globalStart + indices[t * 3 + 1];
        const c = globalStart + indices[t * 3 + 2];
        adj[a].push(b, c);
        adj[b].push(a, c);
        adj[c].push(a, b);
      }
    }

    // Link spatially coincident vertices (UV/normal splits)
    const posMap = new Map();
    for (const entry of primEntries) {
      const { positions, vertCount, globalStart } = entry;
      for (let i = 0; i < vertCount; i += 1) {
        const pi = i * 3;
        const key = `${Math.round(positions[pi] * 1e4)},${Math.round(positions[pi + 1] * 1e4)},${Math.round(positions[pi + 2] * 1e4)}`;
        const gi = globalStart + i;
        const prev = posMap.get(key);
        if (prev !== undefined) {
          adj[gi].push(prev);
          adj[prev].push(gi);
        } else {
          posMap.set(key, gi);
        }
      }
    }

    const nextColors = new Float32Array(totalVertices * 3);
    const nextColored = new Uint8Array(totalVertices);
    for (let pass = 0; pass < 96; pass += 1) {
      let filledThisPass = 0;
      nextColored.set(colored);
      nextColors.set(colors);
      for (let i = 0; i < totalVertices; i += 1) {
        if (colored[i]) continue;
        const neighbors = adj[i];
        let rS = 0, gS = 0, bS = 0, cnt = 0;
        for (let j = 0; j < neighbors.length; j += 1) {
          const nb = neighbors[j];
          if (colored[nb]) {
            rS += colors[nb * 3];
            gS += colors[nb * 3 + 1];
            bS += colors[nb * 3 + 2];
            cnt += 1;
          }
        }
        if (cnt > 0) {
          nextColors[i * 3] = rS / cnt;
          nextColors[i * 3 + 1] = gS / cnt;
          nextColors[i * 3 + 2] = bS / cnt;
          nextColored[i] = 1;
          filledThisPass += 1;
        }
      }
      if (filledThisPass === 0) break;
      colors.set(nextColors);
      colored.set(nextColored);
      diffusedVertices += filledThisPass;
      if (coloredVertices + diffusedVertices >= totalVertices) break;
    }

    // Fallback for any completely disconnected uncolored island
    if (coloredVertices + diffusedVertices < totalVertices) {
      let avgR = 0.55, avgG = 0.52, avgB = 0.48;
      if (coloredVertices > 0) {
        let sR = 0, sG = 0, sB = 0, cCount = 0;
        for (let i = 0; i < totalVertices; i += 1) {
          if (colored[i]) {
            sR += colors[i * 3];
            sG += colors[i * 3 + 1];
            sB += colors[i * 3 + 2];
            cCount += 1;
          }
        }
        if (cCount > 0) {
          avgR = sR / cCount;
          avgG = sG / cCount;
          avgB = sB / cCount;
        }
      }
      for (let i = 0; i < totalVertices; i += 1) {
        if (!colored[i]) {
          colors[i * 3] = avgR;
          colors[i * 3 + 1] = avgG;
          colors[i * 3 + 2] = avgB;
          colored[i] = 1;
          diffusedVertices += 1;
        }
      }
    }
  }

  // Write standards-compliant glTF 2.0 .glb with COLOR_0 (VEC3 FLOAT) appended to BIN chunk
  const outGltf = JSON.parse(JSON.stringify(gltf));
  if (!Array.isArray(outGltf.buffers) || !outGltf.buffers.length) {
    outGltf.buffers = [{ byteLength: 0 }];
  }
  if (!Array.isArray(outGltf.bufferViews)) outGltf.bufferViews = [];
  if (!Array.isArray(outGltf.accessors)) outGltf.accessors = [];
  if (!Array.isArray(outGltf.materials)) outGltf.materials = [];

  const binParts = [];
  const origBinPadded = pad4(binBytes.byteLength);
  if (origBinPadded > 0) {
    const paddedOrig = new Uint8Array(origBinPadded);
    paddedOrig.set(binBytes, 0);
    binParts.push(paddedOrig);
  }
  let binCursor = origBinPadded;

  // Create/update a clean vertex-colored material so baseColorFactor = [1, 1, 1, 1]
  const whiteMatIndex = outGltf.materials.length;
  outGltf.materials.push({
    name: "GoodererVertexColor",
    pbrMetallicRoughness: {
      baseColorFactor: [1, 1, 1, 1],
      metallicFactor: 0.0,
      roughnessFactor: 0.85,
    },
  });

  for (const entry of primEntries) {
    const { meshIndex, primIndex, vertCount, globalStart } = entry;
    const primColors = new Float32Array(vertCount * 3);
    let minR = 1, minG = 1, minB = 1;
    let maxR = 0, maxG = 0, maxB = 0;

    for (let i = 0; i < vertCount; i += 1) {
      const gi = (globalStart + i) * 3;
      const r = Number.isFinite(colors[gi]) ? Math.max(0, Math.min(1, colors[gi])) : 0.5;
      const g = Number.isFinite(colors[gi + 1]) ? Math.max(0, Math.min(1, colors[gi + 1])) : 0.5;
      const b = Number.isFinite(colors[gi + 2]) ? Math.max(0, Math.min(1, colors[gi + 2])) : 0.5;
      primColors[i * 3] = r;
      primColors[i * 3 + 1] = g;
      primColors[i * 3 + 2] = b;
      if (r < minR) minR = r; if (r > maxR) maxR = r;
      if (g < minG) minG = g; if (g > maxG) maxG = g;
      if (b < minB) minB = b; if (b > maxB) maxB = b;
    }

    const colBytes = new Uint8Array(primColors.buffer);
    const bvIndex = outGltf.bufferViews.length;
    outGltf.bufferViews.push({
      buffer: 0,
      byteOffset: binCursor,
      byteLength: colBytes.byteLength,
      target: 34962, // ARRAY_BUFFER
    });
    binParts.push(colBytes);
    binCursor += pad4(colBytes.byteLength);

    const accIndex = outGltf.accessors.length;
    outGltf.accessors.push({
      bufferView: bvIndex,
      componentType: 5126, // FLOAT
      count: vertCount,
      type: "VEC3",
      min: [minR, minG, minB],
      max: [maxR, maxG, maxB],
    });

    const outPrim = outGltf.meshes[meshIndex].primitives[primIndex];
    outPrim.attributes.COLOR_0 = accIndex;
    outPrim.material = whiteMatIndex;
  }

  outGltf.buffers[0].byteLength = binCursor;

  const jsonEncoded = new TextEncoder().encode(JSON.stringify(outGltf));
  const jsonPaddedLen = pad4(jsonEncoded.byteLength);
  const totalGlbLen = 12 + 8 + jsonPaddedLen + 8 + binCursor;

  const glbBuffer = new ArrayBuffer(totalGlbLen);
  const outView = new DataView(glbBuffer);
  const outBytes = new Uint8Array(glbBuffer);

  // Header
  outView.setUint32(0, GLB_MAGIC, true);
  outView.setUint32(4, 2, true);
  outView.setUint32(8, totalGlbLen, true);

  // JSON chunk
  outView.setUint32(12, jsonPaddedLen, true);
  outView.setUint32(16, CHUNK_JSON, true);
  outBytes.set(jsonEncoded, 20);
  for (let i = 20 + jsonEncoded.byteLength; i < 20 + jsonPaddedLen; i += 1) {
    outBytes[i] = 0x20; // space padding per glTF 2.0 spec
  }

  // BIN chunk
  const binChunkStart = 20 + jsonPaddedLen;
  outView.setUint32(binChunkStart, binCursor, true);
  outView.setUint32(binChunkStart + 4, CHUNK_BIN, true);
  let writePos = binChunkStart + 8;
  for (const part of binParts) {
    outBytes.set(part, writePos);
    writePos += pad4(part.byteLength);
  }

  const glbBlob = typeof Blob !== "undefined"
    ? new Blob([glbBuffer], { type: "model/gltf-binary" })
    : null;

  return {
    glbBuffer,
    glbBlob,
    stats: {
      coloredVertices,
      totalVertices,
      diffusedVertices,
      usedViews,
      chosenFrontAxis,
    },
  };
}
