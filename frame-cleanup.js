// Gooderer frame cleanup: optional auto-align, brightness matching (de-flicker),
// and denoise & sharpen for archival still-image sequences (e.g. Muybridge plates).
// Pure JS on ImageData-like objects ({ width, height, data }); no downloads.

export const CLEANUP_LEVELS = ["off", "light", "medium"];

const LUMA_R = 0.2126;
const LUMA_G = 0.7152;
const LUMA_B = 0.0722;

export function normalizeCleanupStrength(value) {
  const level = String(value || "off").toLowerCase();
  return CLEANUP_LEVELS.includes(level) ? level : "off";
}

export function cleanupActive(options = {}) {
  return Boolean(options.autoAlign) || Boolean(options.matchBrightness) ||
    normalizeCleanupStrength(options.cleanupStrength) !== "off";
}

function clampByte(value) {
  return value < 0 ? 0 : value > 255 ? 255 : value;
}

function clamp(value, lo, hi) {
  return value < lo ? lo : value > hi ? hi : value;
}

// ---- Grayscale helpers ------------------------------------------------------

export function toGrayscale(image) {
  const { width, height, data } = image;
  const gray = new Float32Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i += 1, p += 4) {
    gray[i] = LUMA_R * data[p] + LUMA_G * data[p + 1] + LUMA_B * data[p + 2];
  }
  return gray;
}

// Area-average downscale of a grayscale plane so the longest side is ~maxSide.
export function downscaleGray(gray, width, height, maxSide = 256) {
  const factor = Math.max(width, height) / maxSide;
  if (factor <= 1) return { gray, width, height, scaleX: 1, scaleY: 1 };
  const w = Math.max(8, Math.round(width / factor));
  const h = Math.max(8, Math.round(height / factor));
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const y0 = Math.floor((y * height) / h);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / h));
    for (let x = 0; x < w; x += 1) {
      const x0 = Math.floor((x * width) / w);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / w));
      let sum = 0;
      let count = 0;
      for (let yy = y0; yy < y1 && yy < height; yy += 1) {
        const row = yy * width;
        for (let xx = x0; xx < x1 && xx < width; xx += 1) {
          sum += gray[row + xx];
          count += 1;
        }
      }
      out[y * w + x] = count ? sum / count : 0;
    }
  }
  return { gray: out, width: w, height: h, scaleX: width / w, scaleY: height / h };
}

// ---- Auto-align -------------------------------------------------------------

function parseHexColor(color) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(color || "").trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * For "Entire image" (contain) frames, find the letterbox bands (rows/columns
 * that are almost entirely the background colour) so alignment ignores them:
 * letterbox bars never move, so they would otherwise vote for "no shift".
 * Returns { top, bottom, left, right } in pixels.
 */
export function detectLetterbox(image, background) {
  const { width, height, data } = image;
  const bg = parseHexColor(background) || [17, 17, 17];
  const isBg = (x, y) => {
    const p = (y * width + x) * 4;
    return Math.abs(data[p] - bg[0]) <= 3 && Math.abs(data[p + 1] - bg[1]) <= 3 && Math.abs(data[p + 2] - bg[2]) <= 3;
  };
  const rowBg = (y) => {
    let n = 0;
    for (let x = 0; x < width; x += 2) if (isBg(x, y)) n += 1;
    return n / Math.ceil(width / 2) > 0.98;
  };
  const colBg = (x) => {
    let n = 0;
    for (let y = 0; y < height; y += 2) if (isBg(x, y)) n += 1;
    return n / Math.ceil(height / 2) > 0.98;
  };
  let top = 0;
  while (top < height / 3 && rowBg(top)) top += 1;
  let bottom = 0;
  while (bottom < height / 3 && rowBg(height - 1 - bottom)) bottom += 1;
  let left = 0;
  while (left < width / 3 && colBg(left)) left += 1;
  let right = 0;
  while (right < width / 3 && colBg(width - 1 - right)) right += 1;
  return { top, bottom, left, right };
}

function cropImageData(image, box) {
  const { top, bottom, left, right } = box;
  if (!top && !bottom && !left && !right) return image;
  const w = image.width - left - right;
  const h = image.height - top - bottom;
  if (w < 16 || h < 16) return image;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    const src = ((y + top) * image.width + left) * 4;
    out.set(image.data.subarray(src, src + w * 4), y * w * 4);
  }
  return { width: w, height: h, data: out };
}

// Normalize a grayscale plane to zero mean and unit spread so brightness or
// contrast differences between archival plates do not bias the alignment.
function normalizeGray(gray) {
  let sum = 0;
  for (let i = 0; i < gray.length; i += 1) sum += gray[i];
  const mean = sum / gray.length;
  let sq = 0;
  for (let i = 0; i < gray.length; i += 1) sq += (gray[i] - mean) * (gray[i] - mean);
  const std = Math.sqrt(sq / gray.length) || 1;
  const out = new Float32Array(gray.length);
  for (let i = 0; i < gray.length; i += 1) out[i] = ((gray[i] - mean) / std) * 40 + 128;
  return out;
}


// Weight map favouring the outer border (where the static background, grid and
// table usually are) over the centre where the subject moves.
function borderWeights(width, height) {
  const weights = new Float32Array(width * height);
  const bandX = Math.max(1, width * 0.2);
  const bandY = Math.max(1, height * 0.2);
  for (let y = 0; y < height; y += 1) {
    const dyEdge = Math.min(y, height - 1 - y);
    const wy = clamp(1 - dyEdge / bandY, 0, 1);
    for (let x = 0; x < width; x += 1) {
      const dxEdge = Math.min(x, width - 1 - x);
      const wx = clamp(1 - dxEdge / bandX, 0, 1);
      const border = Math.max(wx, wy);
      weights[y * width + x] = 0.3 + 1.7 * border * border;
    }
  }
  return weights;
}

// Robust cost of shifting the moving frame by (dx, dy) onto the reference:
// weighted truncated-L1 (Huber-like) difference. Moving content is the frame
// sampled at (x - dx, y - dy) when the frame's content sits dx, dy away from
// where it is in the reference.
function shiftCost(ref, mov, width, height, weights, dx, dy, delta) {
  const x0 = Math.max(0, -dx);
  const x1 = Math.min(width, width - dx);
  const y0 = Math.max(0, -dy);
  const y1 = Math.min(height, height - dy);
  if (x1 - x0 < width * 0.5 || y1 - y0 < height * 0.5) return Infinity;
  let cost = 0;
  let weightSum = 0;
  for (let y = y0; y < y1; y += 1) {
    const refRow = y * width;
    const movRow = (y + dy) * width;
    for (let x = x0; x < x1; x += 1) {
      const diff = Math.abs(ref[refRow + x] - mov[movRow + (x + dx)]);
      const w = weights[refRow + x];
      cost += w * (diff < delta ? diff : delta);
      weightSum += w;
    }
  }
  return weightSum > 0 ? cost / weightSum : Infinity;
}

function searchBest(ref, mov, width, height, weights, candidates, delta) {
  let best = { dx: 0, dy: 0, cost: Infinity };
  for (const [dx, dy] of candidates) {
    const cost = shiftCost(ref, mov, width, height, weights, dx, dy, delta);
    if (cost < best.cost - 1e-9) best = { dx, dy, cost };
  }
  return best;
}

function range(lo, hi, step = 1) {
  const out = [];
  for (let v = lo; v <= hi; v += step) out.push(v);
  return out;
}

function gridCandidates(dxLo, dxHi, dyLo, dyHi, step, clampX, clampY) {
  const out = [];
  for (let dy = dyLo; dy <= dyHi; dy += step) {
    if (Math.abs(dy) > clampY) continue;
    for (let dx = dxLo; dx <= dxHi; dx += step) {
      if (Math.abs(dx) > clampX) continue;
      out.push([dx, dy]);
    }
  }
  return out;
}

/**
 * Estimate how far the moving frame's content is shifted relative to the
 * reference frame. Returns integer full-resolution { dx, dy }: the moving
 * frame's content appears at reference position + (dx, dy).
 * Robust to a large moving subject via border weighting + truncated L1.
 */
export function estimateTranslation(reference, moving, options = {}) {
  const width = reference.width;
  const height = reference.height;
  if (moving.width !== width || moving.height !== height) {
    throw new Error("estimateTranslation needs frames of the same size.");
  }
  const maxFraction = options.maxShiftFraction ?? 0.08;
  const maxDxFull = Math.max(1, Math.round(width * maxFraction));
  const maxDyFull = Math.max(1, Math.round(height * maxFraction));
  const delta = options.truncation ?? 24;

  const refGrayFull = normalizeGray(reference.gray || toGrayscale(reference));
  const movGrayFull = normalizeGray(moving.gray || toGrayscale(moving));
  const refSmall = downscaleGray(refGrayFull, width, height, options.analysisSide ?? 256);
  const movSmall = downscaleGray(movGrayFull, width, height, options.analysisSide ?? 256);
  const sw = refSmall.width;
  const sh = refSmall.height;
  const smallWeights = borderWeights(sw, sh);

  // Coarse search on a half-size copy of the analysis image.
  const refCoarse = downscaleGray(refSmall.gray, sw, sh, Math.max(sw, sh) / 2);
  const movCoarse = downscaleGray(movSmall.gray, sw, sh, Math.max(sw, sh) / 2);
  const cw = refCoarse.width;
  const ch = refCoarse.height;
  const coarseWeights = borderWeights(cw, ch);
  const cMaxX = Math.ceil(maxDxFull / (width / cw)) + 1;
  const cMaxY = Math.ceil(maxDyFull / (height / ch)) + 1;
  const coarse = searchBest(refCoarse.gray, movCoarse.gray, cw, ch, coarseWeights,
    gridCandidates(-cMaxX, cMaxX, -cMaxY, cMaxY, 1, cMaxX, cMaxY), delta);

  // Fine search at analysis resolution around the coarse winner.
  const fx = Math.round(coarse.dx * (sw / cw));
  const fy = Math.round(coarse.dy * (sh / ch));
  const sMaxX = Math.ceil(maxDxFull / refSmall.scaleX);
  const sMaxY = Math.ceil(maxDyFull / refSmall.scaleY);
  const fine = searchBest(refSmall.gray, movSmall.gray, sw, sh, smallWeights,
    gridCandidates(fx - 3, fx + 3, fy - 3, fy + 3, 1, sMaxX, sMaxY), delta);

  // Full-resolution refinement to 1 px (sampled every 2nd pixel for speed).
  const gx = Math.round(fine.dx * refSmall.scaleX);
  const gy = Math.round(fine.dy * refSmall.scaleY);
  const radiusX = Math.ceil(refSmall.scaleX) + 1;
  const radiusY = Math.ceil(refSmall.scaleY) + 1;
  const stride = Math.max(1, Math.round(Math.max(width, height) / 540));
  const fullWeights = borderWeights(width, height);
  let best = { dx: clamp(gx, -maxDxFull, maxDxFull), dy: clamp(gy, -maxDyFull, maxDyFull), cost: Infinity };
  for (let dy = gy - radiusY; dy <= gy + radiusY; dy += 1) {
    if (Math.abs(dy) > maxDyFull) continue;
    for (let dx = gx - radiusX; dx <= gx + radiusX; dx += 1) {
      if (Math.abs(dx) > maxDxFull) continue;
      const cost = stridedCost(refGrayFull, movGrayFull, width, height, fullWeights, dx, dy, delta, stride);
      if (cost < best.cost - 1e-9) best = { dx, dy, cost };
    }
  }
  const zeroCost = stridedCost(refGrayFull, movGrayFull, width, height, fullWeights, 0, 0, delta, stride);
  return {
    dx: best.dx,
    dy: best.dy,
    cost: best.cost,
    zeroCost,
    maxDx: maxDxFull,
    maxDy: maxDyFull,
    clamped: Math.abs(best.dx) >= maxDxFull || Math.abs(best.dy) >= maxDyFull,
  };
}

function stridedCost(ref, mov, width, height, weights, dx, dy, delta, stride) {
  const x0 = Math.max(0, -dx);
  const x1 = Math.min(width, width - dx);
  const y0 = Math.max(0, -dy);
  const y1 = Math.min(height, height - dy);
  let cost = 0;
  let weightSum = 0;
  for (let y = y0; y < y1; y += stride) {
    const refRow = y * width;
    const movRow = (y + dy) * width;
    for (let x = x0; x < x1; x += stride) {
      const diff = Math.abs(ref[refRow + x] - mov[movRow + (x + dx)]);
      const w = weights[refRow + x];
      cost += w * (diff < delta ? diff : delta);
      weightSum += w;
    }
  }
  return weightSum > 0 ? cost / weightSum : Infinity;
}

/**
 * Shift a frame by (-dx, -dy) so its content lines up with the reference.
 * Edges are filled by clamping to (repeating) the nearest edge pixel, so no
 * black bars appear and the interior stays aligned 1:1 with the reference
 * (a crop/zoom would rescale the content and undo the alignment).
 */
export function alignFrame(image, dx, dy) {
  const { width, height, data } = image;
  dx = Math.round(dx) || 0;
  dy = Math.round(dy) || 0;
  if (!dx && !dy) return image;
  const shifted = new Uint8ClampedArray(data.length);
  for (let y = 0; y < height; y += 1) {
    const sy = clamp(y + dy, 0, height - 1);
    const srcRow = sy * width;
    const dstRow = y * width;
    for (let x = 0; x < width; x += 1) {
      const sx = clamp(x + dx, 0, width - 1);
      const s = (srcRow + sx) * 4;
      const d = (dstRow + x) * 4;
      shifted[d] = data[s];
      shifted[d + 1] = data[s + 1];
      shifted[d + 2] = data[s + 2];
      shifted[d + 3] = data[s + 3];
    }
  }
  return { width, height, data: shifted };
}

// ---- Brightness / contrast matching ----------------------------------------

function parseColor(color) {
  if (!color) return null;
  const m = /^#?([0-9a-f]{6})$/i.exec(String(color).trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Robust luminance statistics: mean and standard deviation of the pixels
 * between the 10th and 90th percentiles. With ignoreBackground, pixels equal
 * (within a small tolerance) to the letterbox background colour are skipped.
 */
export function measureLuminanceStats(image, options = {}) {
  const { width, height, data } = image;
  const bg = options.ignoreBackground ? parseColor(options.background) : null;
  const histogram = new Float64Array(256);
  let total = 0;
  const stride = options.stride ?? 1;
  for (let i = 0; i < width * height; i += stride) {
    const p = i * 4;
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    if (options.ignoreBackground) {
      const pureBlack = r <= 2 && g <= 2 && b <= 2;
      const isBg = bg && Math.abs(r - bg[0]) <= 2 && Math.abs(g - bg[1]) <= 2 && Math.abs(b - bg[2]) <= 2;
      if (pureBlack || isBg) continue;
    }
    const luma = Math.round(LUMA_R * r + LUMA_G * g + LUMA_B * b);
    histogram[clamp(luma, 0, 255)] += 1;
    total += 1;
  }
  if (total < 16) {
    // Almost everything was background; fall back to all pixels.
    return measureLuminanceStats(image, { ...options, ignoreBackground: false });
  }
  const loTarget = total * 0.1;
  const hiTarget = total * 0.9;
  // Percentile contrast: distance between the 10th and 90th percentile. Unlike
  // a standard deviation, a pile-up of clipped pixels at 0 or 255 (blown-out
  // or crushed plates) barely moves percentiles inside the 10th-90th band, so
  // the gain estimate is not inflated by clipping.
  const percentile = (q) => {
    const target = total * q;
    let cum = 0;
    for (let v = 0; v < 256; v += 1) {
      cum += histogram[v];
      if (cum >= target) return v;
    }
    return 255;
  };
  const spread = percentile(0.9) - percentile(0.1);
  let cumulative = 0;
  let sum = 0;
  let sumSq = 0;
  let count = 0;
  for (let v = 0; v < 256; v += 1) {
    const h = histogram[v];
    if (!h) continue;
    const start = cumulative;
    cumulative += h;
    // Fraction of this bin inside [10%, 90%].
    const inside = Math.max(0, Math.min(cumulative, hiTarget) - Math.max(start, loTarget));
    if (inside > 0) {
      sum += v * inside;
      sumSq += v * v * inside;
      count += inside;
    }
  }
  const mean = count ? sum / count : 0;
  const variance = count ? Math.max(0, sumSq / count - mean * mean) : 0;
  return { mean, std: Math.sqrt(variance), spread, pixels: total };
}

export const GAIN_MIN = 0.75;
export const GAIN_MAX = 1.35;
export const OFFSET_MIN = -40;
export const OFFSET_MAX = 40;

export function computeBrightnessMatch(referenceStats, frameStats) {
  let gain = 1;
  const refSpread = referenceStats.spread ?? referenceStats.std;
  const frameSpread = frameStats.spread ?? frameStats.std;
  if (frameSpread > 1 && refSpread > 1) {
    gain = refSpread / frameSpread;
  }
  gain = clamp(gain, GAIN_MIN, GAIN_MAX);
  // Never let the contrast gain push brightness further away from the
  // reference (can happen when a plate is badly blown out or crushed).
  if (frameStats.mean > referenceStats.mean + 1 && gain > 1) gain = 1;
  if (frameStats.mean < referenceStats.mean - 1 && gain < 1) gain = 1;
  const offset = clamp(referenceStats.mean - gain * frameStats.mean, OFFSET_MIN, OFFSET_MAX);
  return { gain, offset };
}

export function applyGainOffset(image, gain, offset) {
  if (Math.abs(gain - 1) < 1e-4 && Math.abs(offset) < 1e-3) return image;
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v += 1) lut[v] = clampByte(Math.round(gain * v + offset));
  const out = new Uint8ClampedArray(image.data.length);
  for (let p = 0; p < out.length; p += 4) {
    out[p] = lut[image.data[p]];
    out[p + 1] = lut[image.data[p + 1]];
    out[p + 2] = lut[image.data[p + 2]];
    out[p + 3] = image.data[p + 3];
  }
  return { width: image.width, height: image.height, data: out };
}

/** Match a frame's brightness/contrast to the reference stats. */
export function matchBrightness(image, referenceStats, options = {}) {
  const stats = measureLuminanceStats(image, options);
  const { gain, offset } = computeBrightnessMatch(referenceStats, stats);
  return { image: applyGainOffset(image, gain, offset), gain, offset, before: stats };
}

// ---- Denoise & sharpen ------------------------------------------------------

const CLEANUP_PRESETS = {
  light: { rangeSigma: 16, spatialSigma: 1.0, sharpen: 0.3, sharpenThreshold: 4 },
  medium: { rangeSigma: 26, spatialSigma: 1.3, sharpen: 0.55, sharpenThreshold: 4 },
};

/**
 * 3x3 edge-preserving (bilateral-style) denoise followed by a gentle unsharp
 * mask. strength: "light" | "medium" ("off" returns the input unchanged).
 */
export function denoiseAndSharpen(image, strength = "light") {
  const level = normalizeCleanupStrength(strength);
  if (level === "off") return image;
  const preset = CLEANUP_PRESETS[level];
  const { width, height, data } = image;
  const n = width * height;
  const luma = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i += 1, p += 4) {
    luma[i] = (54 * data[p] + 183 * data[p + 1] + 19 * data[p + 2]) >> 8;
  }
  // Range weights indexed by absolute luma difference.
  const rangeLut = new Float32Array(256);
  const invTwoSigmaR2 = 1 / (2 * preset.rangeSigma * preset.rangeSigma);
  for (let d = 0; d < 256; d += 1) rangeLut[d] = Math.exp(-d * d * invTwoSigmaR2);
  const s2 = preset.spatialSigma * preset.spatialSigma;
  const wSide = Math.exp(-1 / (2 * s2));
  const wDiag = Math.exp(-1 / s2);
  const kw = [wDiag, wSide, wDiag, wSide, 1, wSide, wDiag, wSide, wDiag];

  const den = new Uint8ClampedArray(data.length);
  for (let y = 0; y < height; y += 1) {
    const rowUp = y > 0 ? -width : 0;
    const rowDown = y < height - 1 ? width : 0;
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      const center = luma[i];
      const xl = x > 0 ? -1 : 0;
      const xr = x < width - 1 ? 1 : 0;
      let wSum = 0;
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      for (let k = 0; k < 9; k += 1) {
        const base = k < 3 ? i + rowUp : k < 6 ? i : i + rowDown;
        const m = k % 3;
        const j = base + (m === 0 ? xl : m === 1 ? 0 : xr);
        let dl = luma[j] - center;
        if (dl < 0) dl = -dl;
        const w = kw[k] * rangeLut[dl];
        const p = j * 4;
        wSum += w;
        rSum += w * data[p];
        gSum += w * data[p + 1];
        bSum += w * data[p + 2];
      }
      const d = i * 4;
      den[d] = rSum / wSum;
      den[d + 1] = gSum / wSum;
      den[d + 2] = bSum / wSum;
      den[d + 3] = data[d + 3];
    }
  }

  // Unsharp mask against a 3x3 box blur of the denoised image. The detail
  // signal is computed from luminance so colour noise is not amplified.
  const amount = preset.sharpen;
  const threshold = preset.sharpenThreshold;
  const denLuma = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i += 1, p += 4) {
    denLuma[i] = 0.2126 * den[p] + 0.7152 * den[p + 1] + 0.0722 * den[p + 2];
  }
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < height; y += 1) {
    const ym = (y > 0 ? y - 1 : 0) * width;
    const y0 = y * width;
    const yp = (y < height - 1 ? y + 1 : height - 1) * width;
    for (let x = 0; x < width; x += 1) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x < width - 1 ? x + 1 : width - 1;
      const i = y0 + x;
      const blur = (
        denLuma[ym + xm] + denLuma[ym + x] + denLuma[ym + xp] +
        denLuma[i - x + xm] + denLuma[i] + denLuma[i - x + xp] +
        denLuma[yp + xm] + denLuma[yp + x] + denLuma[yp + xp]
      ) / 9;
      const detail = denLuma[i] - blur;
      const d = i * 4;
      if (detail >= threshold || detail <= -threshold) {
        const add = amount * detail;
        out[d] = den[d] + add;
        out[d + 1] = den[d + 1] + add;
        out[d + 2] = den[d + 2] + add;
      } else {
        out[d] = den[d];
        out[d + 1] = den[d + 1];
        out[d + 2] = den[d + 2];
      }
      out[d + 3] = den[d + 3];
    }
  }
  return { width, height, data: out };
}

// ---- Pipeline ---------------------------------------------------------------

/**
 * Run the enabled cleanup steps on a sequence of rendered frames (frame 0 is
 * the reference). Returns { frames, report } with per-frame alignment shifts
 * and brightness corrections for logging.
 */
export function processFrameSequence(frames, options = {}) {
  const autoAlign = Boolean(options.autoAlign);
  const match = Boolean(options.matchBrightness);
  const strength = normalizeCleanupStrength(options.cleanupStrength);
  const fit = options.fit || "contain";
  const statsOptions = {
    ignoreBackground: fit === "contain",
    background: options.background,
    stride: Math.max(1, Math.round(Math.sqrt((frames[0]?.width * frames[0]?.height || 1) / 400000))),
  };
  const report = {
    autoAlign,
    matchBrightness: match,
    cleanupStrength: strength,
    frames: frames.map((_, index) => ({ index })),
  };
  if (!frames.length || (!autoAlign && !match && strength === "off")) {
    return { frames: frames.slice(), report };
  }
  const out = frames.slice();
  const reference = frames[0];

  if (match) {
    const refStats = measureLuminanceStats(out[0], statsOptions);
    report.referenceStats = refStats;
    report.frames[0].gain = 1;
    report.frames[0].offset = 0;
    for (let i = 1; i < out.length; i += 1) {
      const result = matchBrightness(out[i], refStats, statsOptions);
      out[i] = result.image;
      report.frames[i].gain = result.gain;
      report.frames[i].offset = result.offset;
    }
  }

  if (autoAlign) {
    const box = fit === "contain" ? detectLetterbox(reference, options.background) : { top: 0, bottom: 0, left: 0, right: 0 };
    report.letterbox = box;
    const refCrop = cropImageData(out[0], box);
    const refGray = toGrayscale(refCrop);
    // Search range is relative to the full output frame.
    const maxShiftFraction = options.maxShiftFraction ?? 0.08;
    report.frames[0].dx = 0;
    report.frames[0].dy = 0;
    for (let i = 1; i < out.length; i += 1) {
      const movCrop = cropImageData(out[i], box);
      const est = estimateTranslation(
        { width: refCrop.width, height: refCrop.height, gray: refGray, data: refCrop.data },
        movCrop,
        {
          maxShiftFraction,
          analysisSide: options.analysisSide,
        },
      );
      // The clamp inside estimateTranslation is relative to the cropped size;
      // enforce the clamp relative to the full frame as well.
      const maxDx = Math.max(1, Math.round(reference.width * maxShiftFraction));
      const maxDy = Math.max(1, Math.round(reference.height * maxShiftFraction));
      let dx = clamp(est.dx, -maxDx, maxDx);
      let dy = clamp(est.dy, -maxDy, maxDy);
      // If shifting barely improves the match, treat it as no shift (noise).
      if (est.cost > est.zeroCost * 0.98) {
        dx = 0;
        dy = 0;
      }
      out[i] = alignFrame(out[i], dx, dy);
      report.frames[i].dx = dx;
      report.frames[i].dy = dy;
      report.frames[i].clamped = Math.abs(dx) >= maxDx || Math.abs(dy) >= maxDy;
    }
  }

  if (strength !== "off") {
    for (let i = 0; i < out.length; i += 1) {
      out[i] = denoiseAndSharpen(out[i], strength);
    }
  }
  return { frames: out, report };
}

export function describeCleanupReport(report) {
  if (!report) return "";
  const parts = [];
  const frames = report.frames || [];
  if (report.autoAlign) {
    const shifts = frames.map((f, i) => "#" + (i + 1) + " (" + (f.dx >= 0 ? "+" : "") + (f.dx ?? 0) + ", " + (f.dy >= 0 ? "+" : "") + (f.dy ?? 0) + ")");
    const maxShift = frames.reduce((m, f) => Math.max(m, Math.abs(f.dx || 0), Math.abs(f.dy || 0)), 0);
    parts.push("Auto-align shifts in px vs frame 1: " + shifts.join(", ") + " (largest " + maxShift + " px)");
  }
  if (report.matchBrightness) {
    const gains = frames.map((f, i) => "#" + (i + 1) + " ×" + (f.gain ?? 1).toFixed(3) + " " + ((f.offset ?? 0) >= 0 ? "+" : "") + (f.offset ?? 0).toFixed(1));
    parts.push("Match brightness gain/offset vs frame 1: " + gains.join(", "));
  }
  if (report.cleanupStrength && report.cleanupStrength !== "off") {
    parts.push("Denoise & sharpen: " + report.cleanupStrength[0].toUpperCase() + report.cleanupStrength.slice(1));
  }
  return parts.join(". ");
}
