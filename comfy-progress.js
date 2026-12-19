// Shared live ComfyUI progress tracking and formatting.
// Used by the video interpolation / AI motion client (local-frame-interpolation.js)
// and the Character 3D client (local-character-3d.js).

const STAGE_NAMES = {
  CheckpointLoaderSimple: "Loading model",
  ImageOnlyCheckpointLoader: "Loading model",
  unCLIPCheckpointLoader: "Loading model",
  CLIPLoader: "Loading text encoder",
  DualCLIPLoader: "Loading text encoder",
  VAELoader: "Loading VAE",
  ModelSamplingAuraFlow: "Preparing model",
  LoadImage: "Loading image",
  GoodererRemoveBackground: "Removing background",
  CLIPVisionEncode: "Encoding views",
  Hunyuan3Dv2ConditioningMultiView: "Combining views",
  Hunyuan3Dv2Conditioning: "Preparing conditioning",
  FluxGuidance: "Preparing conditioning",
  CLIPTextEncode: "Encoding prompt",
  LTXVConditioning: "Preparing conditioning",
  EmptyLatentHunyuan3Dv2: "Preparing 3D latent",
  EmptyLTXVLatentVideo: "Preparing video latent",
  LTXVAddGuide: "Adding guide frames",
  LTXVCropGuides: "Cropping guide frames",
  KSamplerSelect: "Preparing sampler",
  ManualSigmas: "Preparing sampler",
  LTXVScheduler: "Preparing sampler",
  KSampler: "Sampling",
  KSamplerAdvanced: "Sampling",
  SamplerCustom: "Sampling",
  SamplerCustomAdvanced: "Sampling",
  VAEDecodeHunyuan3D: "Volume Decoding",
  VAEDecode: "Decoding frames",
  VAEDecodeTiled: "Decoding frames",
  VoxelToMesh: "Voxel to Mesh",
  SaveGLB: "Saving GLB",
  PreviewImage: "Saving preview frames",
  SaveImage: "Saving frames",
  ImageBatch: "Combining frames",
  VHS_VideoCombine: "Combining MP4",
};

export function friendlyStageName(classType) {
  const type = String(classType || "").trim();
  if (!type) return "Working";
  if (STAGE_NAMES[type]) return STAGE_NAMES[type];
  if (/VFI$/i.test(type)) return `Interpolating frames (${type.replace(/\s*VFI$/i, "")})`;
  if (/RemoveBackground|Rembg/i.test(type)) return "Removing background";
  // Split CamelCase into words for unknown nodes: "FooBarNode" -> "Foo Bar Node".
  return type.replace(/_/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").trim();
}

export function formatClock(ms) {
  const totalSeconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    return `${hours}:${String(minutes % 60).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function formatRate(ratePerSecond) {
  const rate = Number(ratePerSecond);
  if (!Number.isFinite(rate) || rate <= 0) return "";
  if (rate >= 1) return `${rate >= 10 ? Math.round(rate) : rate.toFixed(1)} it/s`;
  const secondsPerItem = 1 / rate;
  return `${secondsPerItem >= 10 ? Math.round(secondsPerItem) : secondsPerItem.toFixed(1)} s/it`;
}

// Estimates the step rate from samples [{ t, value }] taken inside one node.
// Uses the recent window (rolling) so the speed follows the current pace.
export function computeRollingRate(samples, { windowMs = 20000, minSpanMs = 750 } = {}) {
  if (!Array.isArray(samples) || samples.length < 2) return null;
  const last = samples[samples.length - 1];
  let first = samples[0];
  for (let i = samples.length - 2; i >= 0; i -= 1) {
    first = samples[i];
    if (last.t - samples[i].t >= windowMs) break;
  }
  const span = last.t - first.t;
  const advanced = last.value - first.value;
  if (span < minSpanMs || advanced <= 0) return null;
  return advanced / (span / 1000);
}

export function estimateRemainingMs(value, max, ratePerSecond) {
  const v = Number(value);
  const m = Number(max);
  const rate = Number(ratePerSecond);
  if (!Number.isFinite(v) || !Number.isFinite(m) || !Number.isFinite(rate) || rate <= 0) return null;
  if (m <= 0) return null;
  if (v >= m) return 0;
  return ((m - v) / rate) * 1000;
}

// Builds the live status line, e.g.
// "Volume Decoding · 12 / 40 · 30% · 0:18 elapsed · 1.5 it/s · ETA ~0:19"
export function formatProgressStatus(snapshot, now = Date.now()) {
  const snap = snapshot || {};
  const parts = [snap.stage || friendlyStageName(snap.nodeName)];
  const value = Number(snap.value) || 0;
  const max = Number(snap.max) || 0;
  const hasSteps = max > 0;
  if (hasSteps) {
    parts.push(`${value} / ${max}`);
    parts.push(`${Math.round(Math.max(0, Math.min(1, value / max)) * 100)}%`);
  }
  const nodeStartedAt = Number(snap.nodeStartedAt) || 0;
  if (nodeStartedAt > 0) {
    parts.push(`${formatClock(now - nodeStartedAt)} elapsed`);
  } else if (Number(snap.startedAt) > 0) {
    parts.push(`${formatClock(now - Number(snap.startedAt))} elapsed`);
  }
  if (hasSteps && snap.rate > 0) {
    const rateText = formatRate(snap.rate);
    if (rateText) parts.push(rateText);
    const remaining = estimateRemainingMs(value, max, snap.rate);
    if (remaining != null && remaining > 0) parts.push(`ETA ~${formatClock(remaining)}`);
  }
  return parts.join(" · ");
}

// Tracks the active ComfyUI node, its per-node timer, and a rolling step rate.
export class ComfyNodeProgress {
  constructor(workflow, { now = () => Date.now() } = {}) {
    this.workflow = workflow || {};
    this.now = now;
    this.startedAt = this.now();
    this.nodeId = null;
    this.nodeName = null;
    this.nodeStartedAt = 0;
    this.value = 0;
    this.max = 0;
    this.samples = [];
  }

  classTypeOf(nodeId) {
    return this.workflow?.[nodeId]?.class_type || null;
  }

  // Starts a fresh timer and rate history whenever ComfyUI moves to a new node.
  setNode(nodeId, classType = null) {
    const id = nodeId == null ? null : String(nodeId);
    if (id === this.nodeId) return false;
    this.nodeId = id;
    this.nodeName = classType || this.classTypeOf(id) || (id ? `node ${id}` : null);
    this.nodeStartedAt = this.now();
    this.value = 0;
    this.max = 0;
    this.samples = [];
    return true;
  }

  setProgress(value, max, nodeId = null, classType = null) {
    if (nodeId != null) this.setNode(nodeId, classType);
    if (this.nodeStartedAt === 0) this.nodeStartedAt = this.now();
    const v = Number(value) || 0;
    const m = Number(max) || 0;
    // A value that goes backwards means a new pass inside the same node.
    if (v < this.value) this.samples = [];
    this.value = v;
    this.max = m;
    const t = this.now();
    const last = this.samples[this.samples.length - 1];
    if (!last || last.value !== v) this.samples.push({ t, value: v });
    if (this.samples.length > 200) this.samples.shift();
  }

  snapshot() {
    const rate = computeRollingRate(this.samples);
    return {
      nodeId: this.nodeId,
      nodeName: this.nodeName,
      stage: this.nodeName ? friendlyStageName(this.nodeName) : null,
      value: this.value,
      max: this.max,
      nodeStartedAt: this.nodeStartedAt,
      startedAt: this.startedAt,
      rate,
    };
  }

  describe(now = this.now()) {
    return formatProgressStatus(this.snapshot(), now);
  }
}

// Picks the currently running node out of a ComfyUI "progress_state" event.
export function pickRunningProgressNode(nodes) {
  if (!nodes || typeof nodes !== "object") return null;
  const list = Object.values(nodes).filter((node) => node && typeof node === "object");
  const running = list.filter((node) => node.state === "running");
  if (!running.length) return null;
  // Prefer the running node that reports step counts.
  return running.find((node) => Number(node.max) > 1) || running[0];
}
