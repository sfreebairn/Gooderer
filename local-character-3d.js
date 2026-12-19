import { ComfyNodeProgress, pickRunningProgressNode } from "./comfy-progress.js";

const DEFAULT_ADDRESS = "http://127.0.0.1:8188";
const HISTORY_POLL_MS = 1000;
const STATUS_POLL_MS = 2000;
const GLB_MAGIC_LE = 0x46546c67; // "glTF"

export const HUNYUAN3D_CHECKPOINT = "hunyuan3d-dit-v2-mv-turbo_fp16.safetensors";
export const HUNYUAN3D_CHECKPOINT_ALIASES = [
  HUNYUAN3D_CHECKPOINT,
  "hunyuan3d-dit-v2-mv-turbo.safetensors",
  "hunyuan3d-dit-v2-mv_fp16.safetensors",
];

export const CHARACTER_3D_VIEWS = ["front", "left", "back", "right"];

export const BG_REMOVE_NODE = "GoodererRemoveBackground";
export const BG_REMOVE_MODEL = "BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx";

export const HUNYUAN3D_REQUIRED_NODES = [
  "ImageOnlyCheckpointLoader",
  "LoadImage",
  "CLIPVisionEncode",
  "Hunyuan3Dv2ConditioningMultiView",
  "FluxGuidance",
  "ModelSamplingAuraFlow",
  "EmptyLatentHunyuan3Dv2",
  "KSampler",
  "VAEDecodeHunyuan3D",
  "VoxelToMesh",
  "SaveGLB",
];

export const CHARACTER_3D_PRESETS = {
  fast: {
    id: "fast",
    label: "Fast (1080 Ti safe)",
    steps: 16,
    cfg: 1.0,
    guidance: 3.5,
    octreeResolution: 256,
    numChunks: 8000,
    threshold: 0.5,
  },
  detail: {
    id: "detail",
    label: "Higher detail",
    steps: 24,
    cfg: 1.0,
    guidance: 3.5,
    octreeResolution: 320,
    numChunks: 8000,
    threshold: 0.5,
  },
};

export function normalizeComfyAddress(address) {
  const trimmed = String(address || DEFAULT_ADDRESS).trim();
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  return withProtocol.replace(/\/+$/, "");
}

function extractComboChoices(nodeInfo, inputName) {
  const required = nodeInfo?.input?.required?.[inputName];
  const optional = nodeInfo?.input?.optional?.[inputName];
  const spec = required || optional;
  if (!Array.isArray(spec)) return [];
  if (Array.isArray(spec[0])) return spec[0].map((v) => String(v));
  if (spec[0] === "COMBO" && Array.isArray(spec[1]?.options)) {
    return spec[1].options.map((v) => String(v));
  }
  return [];
}

export function inspectCharacter3dCapabilities(objectInfo, { removeBackground = false } = {}) {
  if (!objectInfo || typeof objectInfo !== "object") {
    return {
      ok: false,
      ckptName: null,
      isTurbo: false,
      missingNodes: [...HUNYUAN3D_REQUIRED_NODES],
      missingModels: [HUNYUAN3D_CHECKPOINT],
      message: "ComfyUI did not return node metadata (/object_info).",
    };
  }

  const missingNodes = HUNYUAN3D_REQUIRED_NODES.filter((name) => !objectInfo[name]);
  if (missingNodes.length) {
    return {
      ok: false,
      ckptName: null,
      isTurbo: false,
      missingNodes,
      missingModels: [],
      message:
        `ComfyUI is missing built-in 3D node(s): ${missingNodes.join(", ")}. ` +
        "Update ComfyUI (git pull inside services\\ComfyUI) and restart start-local.bat. No extra custom nodes are required.",
    };
  }

  const checkpoints = extractComboChoices(objectInfo.ImageOnlyCheckpointLoader, "ckpt_name");
  let ckptName = null;
  for (const preferred of HUNYUAN3D_CHECKPOINT_ALIASES) {
    const match = checkpoints.find(
      (name) => name === preferred || name.endsWith(`/${preferred}`) || name.endsWith(`\\${preferred}`),
    );
    if (match) {
      ckptName = match;
      break;
    }
  }

  if (!ckptName) {
    return {
      ok: false,
      ckptName: null,
      isTurbo: false,
      missingNodes: [],
      missingModels: [HUNYUAN3D_CHECKPOINT],
      message:
        `Character 3D model file not found in ComfyUI: ${HUNYUAN3D_CHECKPOINT}. ` +
        "Download it once from your Gooderer folder with: " +
        "powershell -ExecutionPolicy Bypass -File download-models.ps1 -Character3D " +
        "(then restart ComfyUI or refresh).",
    };
  }

  if (removeBackground && !objectInfo[BG_REMOVE_NODE]) {
    return {
      ok: false,
      ckptName,
      isTurbo: /turbo/i.test(ckptName),
      missingNodes: [BG_REMOVE_NODE],
      missingModels: [],
      message:
        `AI background removal node (${BG_REMOVE_NODE}) is not loaded in ComfyUI. ` +
        "Run from your Gooderer folder: powershell -ExecutionPolicy Bypass -File download-models.ps1 -Character3D " +
        "then restart ComfyUI (start-local.bat). Or uncheck \"Auto-remove background (AI)\" to build without it.",
    };
  }

  const isTurbo = /turbo/i.test(ckptName);
  return {
    ok: true,
    ckptName,
    isTurbo,
    missingNodes: [],
    missingModels: [],
    message: null,
  };
}

export function createHunyuan3dMvWorkflow({
  views,
  ckptName = HUNYUAN3D_CHECKPOINT,
  quality = "fast",
  seed = 42,
  filenamePrefix = "mesh/Gooderer",
  removeBackground = false,
}) {
  if (!views || typeof views !== "object" || !CHARACTER_3D_VIEWS.some((v) => Boolean(views[v]))) {
    throw new Error("Character 3D workflow requires at least one view image (front, left, back, or right).");
  }

  const preset = CHARACTER_3D_PRESETS[quality] || CHARACTER_3D_PRESETS.fast;
  const isTurbo = /turbo/i.test(String(ckptName || ""));
  const steps = isTurbo ? preset.steps : Math.max(20, preset.steps);
  const cfg = isTurbo ? preset.cfg : 7.5;
  const safeSeed = Number.isFinite(Number(seed)) ? Math.max(0, Math.floor(Number(seed))) : 42;

  const workflow = {
    "1": {
      class_type: "ImageOnlyCheckpointLoader",
      inputs: {
        ckpt_name: ckptName,
      },
    },
    "2": {
      class_type: "ModelSamplingAuraFlow",
      inputs: {
        model: ["1", 0],
        shift: 1.0,
      },
    },
    "3": {
      class_type: "EmptyLatentHunyuan3Dv2",
      inputs: {
        resolution: 3072,
        batch_size: 1,
      },
    },
  };

  const conditioningInputs = {};
  // View nodes start at 30, above the fixed node ids 1-3 and 20-25.
  let nextId = 30;
  for (const viewName of CHARACTER_3D_VIEWS) {
    const uploadedName = views[viewName];
    if (!uploadedName) continue;
    const loadId = String(nextId);
    const clipId = String(nextId + 1);
    nextId += 2;
    workflow[loadId] = {
      class_type: "LoadImage",
      inputs: {
        image: uploadedName,
      },
    };
    let imageRef = [loadId, 0];
    if (removeBackground) {
      const bgId = String(nextId);
      nextId += 1;
      workflow[bgId] = {
        class_type: BG_REMOVE_NODE,
        inputs: {
          image: [loadId, 0],
          subject_fill: BG_REMOVE_SUBJECT_FILL,
          output_size: BG_REMOVE_OUTPUT_SIZE,
        },
      };
      imageRef = [bgId, 0];
    }
    workflow[clipId] = {
      class_type: "CLIPVisionEncode",
      inputs: {
        clip_vision: ["1", 1],
        image: imageRef,
        crop: "none",
      },
    };
    conditioningInputs[viewName] = [clipId, 0];
  }

  workflow["20"] = {
    class_type: "Hunyuan3Dv2ConditioningMultiView",
    inputs: conditioningInputs,
  };

  let positiveRef = ["20", 0];
  if (isTurbo) {
    workflow["21"] = {
      class_type: "FluxGuidance",
      inputs: {
        conditioning: ["20", 0],
        guidance: preset.guidance,
      },
    };
    positiveRef = ["21", 0];
  }

  workflow["22"] = {
    class_type: "KSampler",
    inputs: {
      model: ["2", 0],
      positive: positiveRef,
      negative: ["20", 1],
      latent_image: ["3", 0],
      seed: safeSeed,
      steps,
      cfg,
      sampler_name: "euler",
      scheduler: "normal",
      denoise: 1.0,
    },
  };

  workflow["23"] = {
    class_type: "VAEDecodeHunyuan3D",
    inputs: {
      samples: ["22", 0],
      vae: ["1", 2],
      num_chunks: preset.numChunks,
      octree_resolution: preset.octreeResolution,
    },
  };

  workflow["24"] = {
    class_type: "VoxelToMesh",
    inputs: {
      voxel: ["23", 0],
      algorithm: "surface net",
      threshold: preset.threshold,
    },
  };

  workflow["25"] = {
    class_type: "SaveGLB",
    inputs: {
      mesh: ["24", 0],
      filename_prefix: filenamePrefix,
    },
  };

  return workflow;
}

function parseSavedOutputItem(item) {
  if (!item) return null;
  if (typeof item === "string") {
    const cleaned = item.replace(/\\/g, "/").replace(/^\/+/, "");
    const slash = cleaned.lastIndexOf("/");
    const filename = slash >= 0 ? cleaned.slice(slash + 1) : cleaned;
    const subfolder = slash >= 0 ? cleaned.slice(0, slash) : "";
    if (!/\.glb$/i.test(filename)) return null;
    return { filename, subfolder, type: "output" };
  }
  if (typeof item === "object" && typeof item.filename === "string") {
    if (!/\.glb$/i.test(item.filename)) return null;
    return {
      filename: item.filename,
      subfolder: item.subfolder || "",
      type: item.type || "output",
    };
  }
  return null;
}

export function extractGlbOutputFromHistory(historyEntry, saveNodeId = "25") {
  const outputs = historyEntry?.outputs;
  if (!outputs || typeof outputs !== "object") return null;

  const candidateNodes = [];
  if (outputs[saveNodeId]) candidateNodes.push(outputs[saveNodeId]);
  for (const [nodeId, nodeOut] of Object.entries(outputs)) {
    if (nodeId !== saveNodeId) candidateNodes.push(nodeOut);
  }

  for (const nodeOut of candidateNodes) {
    if (!nodeOut || typeof nodeOut !== "object") continue;
    for (const key of ["3d", "mesh", "files", "result", "models", "gifs", "images"]) {
      const list = nodeOut[key];
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        const parsed = parseSavedOutputItem(item);
        if (parsed) return parsed;
      }
    }
  }
  return null;
}

export function validateGlbHeader(arrayBuffer) {
  if (!(arrayBuffer instanceof ArrayBuffer) && !ArrayBuffer.isView(arrayBuffer)) {
    return { ok: false, reason: "Expected binary GLB buffer." };
  }
  const bytes = arrayBuffer instanceof ArrayBuffer
    ? new Uint8Array(arrayBuffer)
    : new Uint8Array(arrayBuffer.buffer, arrayBuffer.byteOffset, arrayBuffer.byteLength);
  if (bytes.byteLength < 20) {
    return { ok: false, reason: `GLB file is too small (${bytes.byteLength} bytes).` };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  const version = view.getUint32(4, true);
  const declaredLength = view.getUint32(8, true);
  if (magic !== GLB_MAGIC_LE) {
    return { ok: false, reason: `Invalid GLB magic header (0x${magic.toString(16)}).` };
  }
  if (version !== 2) {
    return { ok: false, reason: `Unsupported glTF binary version (${version}); expected 2.` };
  }
  if (declaredLength < 20 || declaredLength > bytes.byteLength) {
    return { ok: false, reason: `Truncated GLB payload (header says ${declaredLength} bytes, got ${bytes.byteLength}).` };
  }
  return { ok: true, version, length: declaredLength };
}

/**
 * Prepares a view image (canvas or ImageBitmap) as a clean square PNG on a
 * neutral white background for Hunyuan3D. Optionally removes a uniform border
 * background by flood-filling from image edges and recentering the character.
 */
export function prepareViewImageCanvas(source, { size = 512, removeSolidBackground = false } = {}) {
  const srcW = source.width || source.naturalWidth || 0;
  const srcH = source.height || source.naturalHeight || 0;
  if (!srcW || !srcH) throw new Error("View image has zero dimensions.");

  // Work at a reasonable resolution first
  const workScale = Math.min(1, size / Math.max(srcW, srcH));
  const workW = Math.max(1, Math.round(srcW * workScale));
  const workH = Math.max(1, Math.round(srcH * workScale));

  const workCanvas = document.createElement("canvas");
  workCanvas.width = workW;
  workCanvas.height = workH;
  const workCtx = workCanvas.getContext("2d", { willReadFrequently: true });
  workCtx.fillStyle = "#ffffff";
  workCtx.fillRect(0, 0, workW, workH);
  workCtx.drawImage(source, 0, 0, workW, workH);

  let cropX = 0;
  let cropY = 0;
  let cropW = workW;
  let cropH = workH;

  if (removeSolidBackground && workW >= 8 && workH >= 8) {
    const imgData = workCtx.getImageData(0, 0, workW, workH);
    const data = imgData.data;

    // Average the 4 corner pixels as the background reference
    const cornerOffsets = [
      0,
      (workW - 1) * 4,
      ((workH - 1) * workW) * 4,
      ((workH - 1) * workW + (workW - 1)) * 4,
    ];
    let bgR = 0;
    let bgG = 0;
    let bgB = 0;
    for (const o of cornerOffsets) {
      bgR += data[o];
      bgG += data[o + 1];
      bgB += data[o + 2];
    }
    bgR /= 4;
    bgG /= 4;
    bgB /= 4;

    const tolSq = 38 * 38 * 3;
    const total = workW * workH;
    const visited = new Uint8Array(total);
    const isBg = new Uint8Array(total);
    const queue = new Int32Array(total);
    let qHead = 0;
    let qTail = 0;

    const tryEnqueue = (idx) => {
      if (visited[idx]) return;
      visited[idx] = 1;
      const o = idx * 4;
      const dr = data[o] - bgR;
      const dg = data[o + 1] - bgG;
      const db = data[o + 2] - bgB;
      if (dr * dr + dg * dg + db * db <= tolSq) {
        isBg[idx] = 1;
        queue[qTail++] = idx;
      }
    };

    for (let x = 0; x < workW; x += 1) {
      tryEnqueue(x);
      tryEnqueue((workH - 1) * workW + x);
    }
    for (let y = 1; y < workH - 1; y += 1) {
      tryEnqueue(y * workW);
      tryEnqueue(y * workW + (workW - 1));
    }

    while (qHead < qTail) {
      const idx = queue[qHead++];
      const x = idx % workW;
      const y = (idx - x) / workW;
      if (x > 0) tryEnqueue(idx - 1);
      if (x < workW - 1) tryEnqueue(idx + 1);
      if (y > 0) tryEnqueue(idx - workW);
      if (y < workH - 1) tryEnqueue(idx + workW);
    }

    let minX = workW;
    let minY = workH;
    let maxX = -1;
    let maxY = -1;
    let fgCount = 0;
    for (let i = 0; i < total; i += 1) {
      if (isBg[i]) {
        const o = i * 4;
        data[o] = 255;
        data[o + 1] = 255;
        data[o + 2] = 255;
        data[o + 3] = 255;
      } else {
        fgCount += 1;
        const x = i % workW;
        const y = (i - x) / workW;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }

    // Only apply crop/cleanup if a sensible foreground remains (at least 2% of pixels)
    if (fgCount > total * 0.02 && maxX > minX && maxY > minY) {
      workCtx.putImageData(imgData, 0, 0);
      cropX = minX;
      cropY = minY;
      cropW = maxX - minX + 1;
      cropH = maxY - minY + 1;
    }
  }

  const outCanvas = document.createElement("canvas");
  outCanvas.width = size;
  outCanvas.height = size;
  const outCtx = outCanvas.getContext("2d");
  outCtx.fillStyle = "#ffffff";
  outCtx.fillRect(0, 0, size, size);

  const margin = removeSolidBackground ? Math.round(size * 0.08) : Math.round(size * 0.04);
  const avail = size - margin * 2;
  const fitScale = Math.min(avail / cropW, avail / cropH);
  const drawW = Math.max(1, Math.round(cropW * fitScale));
  const drawH = Math.max(1, Math.round(cropH * fitScale));
  const drawX = Math.round((size - drawW) / 2);
  const drawY = Math.round((size - drawH) / 2);

  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = "high";
  outCtx.drawImage(workCanvas, cropX, cropY, cropW, cropH, drawX, drawY, drawW, drawH);
  return outCanvas;
}

export class LocalCharacter3dProvider {
  constructor({ address = DEFAULT_ADDRESS, onLog = null } = {}) {
    this.address = normalizeComfyAddress(address);
    this.onLog = typeof onLog === "function" ? onLog : null;
    this.aborted = false;
    this.activeSocket = null;
    this.activeController = null;
  }

  log(level, message, details) {
    if (!this.onLog) return;
    try {
      this.onLog(level, message, details);
    } catch {
      // Never let logging break generation.
    }
  }

  interrupt() {
    return this.cancel();
  }

  async cancel() {
    this.aborted = true;
    try {
      this.activeController?.abort();
    } catch {
      // ignore
    }
    try {
      this.activeSocket?.close();
    } catch {
      // ignore
    }
    this.activeSocket = null;
    try {
      await fetch(`${this.address}/interrupt`, { method: "POST" });
      this.log("info", "Sent /interrupt to ComfyUI to stop 3D generation.");
    } catch {
      // ignore
    }
  }

  async fetchJson(path, options = {}) {
    const controller = new AbortController();
    this.activeController = controller;
    try {
      const response = await fetch(`${this.address}${path}`, {
        ...options,
        signal: controller.signal,
      });
      if (!response.ok) {
        let body = "";
        try {
          body = await response.text();
        } catch {
          // ignore
        }
        throw new Error(`ComfyUI returned HTTP ${response.status} for ${path}${body ? `: ${body.slice(0, 300)}` : ""}`);
      }
      return await response.json();
    } catch (error) {
      if (this.aborted || error?.name === "AbortError") {
        throw new Error("3D generation canceled.");
      }
      if (error instanceof TypeError) {
        throw new Error(
          `Could not reach ComfyUI at ${this.address}. Start ComfyUI with start-local.bat (or --enable-cors-header "*") and check the ComfyUI address.`,
        );
      }
      throw error;
    } finally {
      if (this.activeController === controller) this.activeController = null;
    }
  }

  async uploadViewBlob(blob, filename) {
    const form = new FormData();
    form.append("image", blob, filename);
    form.append("overwrite", "true");
    const data = await this.fetchJson("/upload/image", {
      method: "POST",
      body: form,
    });
    if (!data?.name) {
      throw new Error(`ComfyUI did not return an uploaded filename for ${filename}.`);
    }
    return data.subfolder ? `${data.subfolder}/${data.name}` : data.name;
  }

  async waitForPromptResult(promptId, clientId, onProgress, onStatus, workflow = {}, waitOptions = {}) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let ws = null;
      let pollTimer = null;
      let tickTimer = null;
      const tracker = new ComfyNodeProgress(workflow);
      let lastLiveStatus = "";

      // Refresh the live line every second so elapsed time keeps counting
      // between ComfyUI progress events (e.g. during Volume Decoding).
      const showLive = () => {
        if (settled || tracker.nodeId == null) return;
        const snap = tracker.snapshot();
        const text = `ComfyUI: ${tracker.describe()}…`;
        if (text !== lastLiveStatus) {
          lastLiveStatus = text;
          onStatus?.(text);
        }
        // Only the sampler's steps drive the overall bar; later stages set their own marks.
        if (snap.max > 0 && tracker.classTypeOf(snap.nodeId) === "KSampler") {
          onProgress?.(0.15 + Math.max(0, Math.min(1, snap.value / snap.max)) * 0.65);
        }
      };

      const cleanup = () => {
        if (pollTimer) clearInterval(pollTimer);
        pollTimer = null;
        if (tickTimer) clearInterval(tickTimer);
        tickTimer = null;
        if (ws) {
          try {
            ws.close();
          } catch {
            // ignore
          }
          if (this.activeSocket === ws) this.activeSocket = null;
          ws = null;
        }
      };

      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err) reject(err);
        else resolve(value);
      };

      const checkHistory = async () => {
        if (this.aborted) {
          finish(new Error("3D generation canceled."));
          return;
        }
        try {
          const hist = await this.fetchJson(`/history/${encodeURIComponent(promptId)}`);
          const entry = hist?.[promptId];
          if (!entry) return;
          if (entry.status?.status_str === "error") {
            const detail = JSON.stringify(entry.status?.messages || entry.status).slice(0, 600);
            finish(new Error(`ComfyUI 3D workflow failed: ${detail}`));
            return;
          }
          const extract = typeof waitOptions.extract === "function" ? waitOptions.extract : null;
          const found = extract ? extract(entry) : extractGlbOutputFromHistory(entry, "25");
          if (found) {
            finish(null, found);
          } else if (entry.status?.completed) {
            finish(new Error(
              extract
                ? (waitOptions.missingMessage || "ComfyUI finished, but the expected output was not returned.")
                : "ComfyUI finished the 3D workflow, but SaveGLB did not return a .glb file.",
            ));
          }
        } catch (err) {
          if (this.aborted) finish(err);
        }
      };

      try {
        const wsUrl = this.address.replace(/^http/i, "ws") + `/ws?clientId=${encodeURIComponent(clientId)}`;
        ws = new WebSocket(wsUrl);
        this.activeSocket = ws;
        ws.addEventListener("message", (event) => {
          if (typeof event.data !== "string") return;
          let msg;
          try {
            msg = JSON.parse(event.data);
          } catch {
            return;
          }
          if (msg.type === "progress" && msg.data?.prompt_id === promptId) {
            const nodeId = msg.data.node != null ? String(msg.data.node) : (tracker.nodeId ?? "22");
            tracker.setProgress(Number(msg.data.value) || 0, Number(msg.data.max) || 0, nodeId);
            showLive();
          } else if (msg.type === "progress_state" && msg.data?.prompt_id === promptId) {
            const running = pickRunningProgressNode(msg.data.nodes);
            const id = running ? (running.node_id ?? running.real_node_id ?? running.display_node_id) : null;
            if (id != null) {
              if (Number(running.max) > 0) {
                tracker.setProgress(Number(running.value) || 0, Number(running.max) || 0, String(id));
              } else {
                tracker.setNode(String(id));
              }
              showLive();
            }
          } else if (msg.type === "executing" && msg.data?.prompt_id === promptId) {
            const nodeId = msg.data.node;
            if (nodeId === null) {
              checkHistory();
            } else if (nodeId != null) {
              tracker.setNode(String(nodeId));
              if (String(nodeId) === "23") onProgress?.(0.82);
              else if (String(nodeId) === "24") onProgress?.(0.9);
              else if (String(nodeId) === "25") onProgress?.(0.95);
              showLive();
            }
          } else if (msg.type === "execution_error" && msg.data?.prompt_id === promptId) {
            const detail = msg.data?.exception_message || "Unknown ComfyUI execution error.";
            const nodeType = msg.data?.node_type ? ` (${msg.data.node_type})` : "";
            finish(new Error(`ComfyUI error${nodeType}: ${detail}`));
          } else if (msg.type === "execution_interrupted" && msg.data?.prompt_id === promptId) {
            finish(new Error(waitOptions.canceledMessage || "3D generation canceled."));
          }
        });
      } catch {
        // Polling fallback handles everything if WebSocket is unavailable.
      }

      pollTimer = setInterval(checkHistory, HISTORY_POLL_MS);
      tickTimer = setInterval(showLive, 1000);
    });
  }

  async generateGlb(viewBlobs, options = {}, onStatus = null) {
    this.aborted = false;
    const {
      quality = "fast",
      seed = Math.floor(Math.random() * 1_000_000_000),
      onProgress = null,
      removeBackground = false,
    } = options;

    onStatus?.("Checking ComfyUI 3D nodes & Hunyuan3D-2mv model…");
    onProgress?.(0.03);
    const objectInfo = await this.fetchJson("/object_info");
    const cap = inspectCharacter3dCapabilities(objectInfo, { removeBackground: Boolean(removeBackground) });
    if (!cap.ok) {
      throw new Error(cap.message);
    }
    this.log("info", `Character 3D preflight passed: ${cap.ckptName}`, {
      quality,
      removeBackground: Boolean(removeBackground),
      views: Object.keys(viewBlobs).filter((k) => Boolean(viewBlobs[k])),
    });

    const uploadedViews = {};
    const activeViews = CHARACTER_3D_VIEWS.filter((v) => Boolean(viewBlobs[v]));
    if (!activeViews.length) {
      throw new Error("Add at least one angle image (Front, Left, Back, or Right) to build a 3D model.");
    }

    for (let i = 0; i < activeViews.length; i += 1) {
      if (this.aborted) throw new Error("3D generation canceled.");
      const viewName = activeViews[i];
      onStatus?.(`Uploading ${viewName} view (${i + 1}/${activeViews.length})…`);
      onProgress?.(0.05 + ((i + 1) / activeViews.length) * 0.08);
      uploadedViews[viewName] = await this.uploadViewBlob(
        viewBlobs[viewName],
        `gooderer-3d-${viewName}-${Date.now()}.png`,
      );
    }

    const workflow = createHunyuan3dMvWorkflow({
      views: uploadedViews,
      ckptName: cap.ckptName,
      quality,
      seed,
      filenamePrefix: "mesh/Gooderer",
      removeBackground: Boolean(removeBackground),
    });

    const clientId = `gooderer-3d-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    onStatus?.("Queuing Hunyuan3D-2mv workflow in ComfyUI…");
    onProgress?.(0.14);
    const queued = await this.fetchJson("/prompt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: workflow, client_id: clientId }),
    });
    if (!queued?.prompt_id) {
      throw new Error("ComfyUI did not return a prompt_id for the 3D workflow.");
    }
    this.log("info", `Queued Hunyuan3D-2mv prompt ${queued.prompt_id} (${activeViews.length} view${activeViews.length === 1 ? "" : "s"}).`);

    const glbInfo = await this.waitForPromptResult(queued.prompt_id, clientId, onProgress, onStatus, workflow);
    if (this.aborted) throw new Error("3D generation canceled.");

    onStatus?.("Downloading generated .glb mesh…");
    onProgress?.(0.97);
    const params = new URLSearchParams({
      filename: glbInfo.filename,
      subfolder: glbInfo.subfolder || "",
      type: glbInfo.type || "output",
    });
    const controller = new AbortController();
    this.activeController = controller;
    let arrayBuffer;
    try {
      const resp = await fetch(`${this.address}/view?${params.toString()}`, {
        signal: controller.signal,
      });
      if (!resp.ok) {
        throw new Error(`Failed to download .glb from ComfyUI (HTTP ${resp.status}).`);
      }
      arrayBuffer = await resp.arrayBuffer();
    } finally {
      if (this.activeController === controller) this.activeController = null;
    }

    const headerCheck = validateGlbHeader(arrayBuffer);
    if (!headerCheck.ok) {
      throw new Error(`ComfyUI returned an invalid .glb file: ${headerCheck.reason}`);
    }

    onProgress?.(1);
    const blob = new Blob([arrayBuffer], { type: "model/gltf-binary" });
    return {
      blob,
      arrayBuffer,
      filename: glbInfo.filename,
      viewCount: activeViews.length,
      views: activeViews,
      preset: CHARACTER_3D_PRESETS[quality] || CHARACTER_3D_PRESETS.fast,
      checkpoint: cap.ckptName,
    };
  }
}

// ---------------------------------------------------------------------------
// Step 1: AI background-removal (cutout) preview, before Hunyuan3D runs.
// ---------------------------------------------------------------------------

export const BG_REMOVE_SUBJECT_FILL = 0.78;
export const BG_REMOVE_OUTPUT_SIZE = 512;

/**
 * Builds a minimal CPU-only ComfyUI graph that runs the AI background removal on
 * each provided view and exposes the result through PreviewImage:
 *   LoadImage -> GoodererRemoveBackground -> PreviewImage
 * Returns { workflow, previewNodeByView } where previewNodeByView maps each view
 * name (front/left/back/right) to its PreviewImage node id.
 */
export function createBackgroundRemovalPreviewWorkflow({ views, includeAlignedOriginal = true } = {}) {
  if (!views || typeof views !== "object" || !CHARACTER_3D_VIEWS.some((v) => Boolean(views[v]))) {
    throw new Error("Cutout preview requires at least one view image (front, left, back, or right).");
  }
  const workflow = {};
  const previewNodeByView = {};
  const alignedPreviewNodeByView = {};
  let nextId = 1;
  for (const viewName of CHARACTER_3D_VIEWS) {
    const uploadedName = views[viewName];
    if (!uploadedName) continue;
    const loadId = String(nextId);
    const bgId = String(nextId + 1);
    const previewId = String(nextId + 2);
    nextId += 3;
    workflow[loadId] = {
      class_type: "LoadImage",
      inputs: { image: uploadedName },
    };
    workflow[bgId] = {
      class_type: BG_REMOVE_NODE,
      inputs: {
        image: [loadId, 0],
        subject_fill: BG_REMOVE_SUBJECT_FILL,
        output_size: BG_REMOVE_OUTPUT_SIZE,
      },
    };
    workflow[previewId] = {
      class_type: "PreviewImage",
      inputs: { images: [bgId, 0] },
    };
    previewNodeByView[viewName] = previewId;
    if (includeAlignedOriginal) {
      const alignedPreviewId = String(nextId);
      nextId += 1;
      workflow[alignedPreviewId] = {
        class_type: "PreviewImage",
        inputs: { images: [bgId, 1] },
      };
      alignedPreviewNodeByView[viewName] = alignedPreviewId;
    }
  }
  return { workflow, previewNodeByView, alignedPreviewNodeByView };
}

function parsePreviewImageItem(item) {
  if (!item || typeof item !== "object" || typeof item.filename !== "string" || !item.filename) return null;
  return {
    filename: item.filename,
    subfolder: item.subfolder || "",
    type: item.type || "temp",
  };
}

/**
 * Reads the cutout preview images out of a ComfyUI /history entry.
 * Returns { [viewName]: { filename, subfolder, type } } for every view whose
 * PreviewImage node produced an image.
 */
export function extractPreviewOutputsFromHistory(historyEntry, previewNodeByView) {
  const result = {};
  const outputs = historyEntry?.outputs;
  if (!outputs || typeof outputs !== "object" || !previewNodeByView) return result;
  for (const viewName of CHARACTER_3D_VIEWS) {
    const nodeId = previewNodeByView[viewName];
    if (nodeId == null) continue;
    const nodeOut = outputs[String(nodeId)];
    const images = nodeOut?.images;
    if (!Array.isArray(images)) continue;
    for (const item of images) {
      const parsed = parsePreviewImageItem(item);
      if (parsed) {
        result[viewName] = parsed;
        break;
      }
    }
  }
  return result;
}

/**
 * Step 1 of the Character 3D build: upload the views, run only the AI
 * background removal in ComfyUI (CPU, no Hunyuan3D model load) and download
 * each cutout so the user can inspect it before the 3D build.
 *
 * views: { [viewName]: Blob }
 * Returns { cutouts: { [viewName]: { blob, filename, mimeType } }, promptId, provider }.
 * `provider` lets the caller cancel the preview through provider.cancel().
 */
export async function runBackgroundRemovalPreview({ address, views, onStatus, onProgress, onProvider } = {}) {
  const provider = new LocalCharacter3dProvider({ address });
  onProvider?.(provider);
  const viewBlobs = views || {};
  const activeViews = CHARACTER_3D_VIEWS.filter((v) => Boolean(viewBlobs[v]));
  if (!activeViews.length) {
    throw new Error("Add at least one angle image (Front, Left, Back, or Right) to preview background removal.");
  }

  onStatus?.("Step 1: checking ComfyUI AI background-removal node…");
  onProgress?.(0.03);
  const objectInfo = await provider.fetchJson("/object_info");
  const cap = inspectCharacter3dCapabilities(objectInfo, { removeBackground: true });
  if (!cap.ok) throw new Error(cap.message);
  if (!objectInfo.PreviewImage) {
    throw new Error("ComfyUI is missing the built-in PreviewImage node. Update ComfyUI and restart start-local.bat.");
  }

  const uploadedViews = {};
  const stamp = Date.now();
  for (let i = 0; i < activeViews.length; i += 1) {
    if (provider.aborted) throw new Error("Cutout preview canceled.");
    const viewName = activeViews[i];
    onStatus?.(`Step 1: uploading ${viewName} view (${i + 1}/${activeViews.length})…`);
    onProgress?.(0.05 + ((i + 1) / activeViews.length) * 0.2);
    uploadedViews[viewName] = await provider.uploadViewBlob(
      viewBlobs[viewName],
      `gooderer-cutout-${viewName}-${stamp}.png`,
    );
  }

  const bgNodeOutputs = objectInfo[BG_REMOVE_NODE]?.output;
  const hasAlignedOriginalOutput = Array.isArray(bgNodeOutputs) && bgNodeOutputs.length >= 2;
  const { workflow, previewNodeByView, alignedPreviewNodeByView } = createBackgroundRemovalPreviewWorkflow({
    views: uploadedViews,
    includeAlignedOriginal: hasAlignedOriginalOutput,
  });
  const clientId = `gooderer-cutout-${stamp}-${Math.random().toString(36).slice(2, 8)}`;
  onStatus?.("Step 1: running AI background removal (CPU)…");
  onProgress?.(0.3);
  const queued = await provider.fetchJson("/prompt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: workflow, client_id: clientId }),
  });
  if (!queued?.prompt_id) {
    throw new Error("ComfyUI did not return a prompt_id for the cutout preview.");
  }
  const promptId = queued.prompt_id;
  provider.log("info", `Queued cutout preview prompt ${promptId} (${activeViews.join(", ")}).`);

  const previewOutputs = await provider.waitForPromptResult(
    promptId,
    clientId,
    (fraction) => onProgress?.(0.3 + Math.max(0, Math.min(1, fraction)) * 0.5),
    (message) => onStatus?.(String(message).replace(/^ComfyUI:/, "Step 1 · ComfyUI:")),
    workflow,
    {
      canceledMessage: "Cutout preview canceled.",
      missingMessage: "ComfyUI finished the cutout preview, but no preview images were returned.",
      extract: (entry) => {
        const cutoutsFound = extractPreviewOutputsFromHistory(entry, previewNodeByView);
        if (!activeViews.every((v) => Boolean(cutoutsFound[v]))) return null;
        const alignedFound = hasAlignedOriginalOutput
          ? extractPreviewOutputsFromHistory(entry, alignedPreviewNodeByView)
          : {};
        if (hasAlignedOriginalOutput && !activeViews.every((v) => Boolean(alignedFound[v]))) return null;
        return { cutoutsFound, alignedFound };
      },
    },
  );
  if (provider.aborted) throw new Error("Cutout preview canceled.");

  const fetchPreviewBlob = async (info, label) => {
    const params = new URLSearchParams({
      filename: info.filename,
      subfolder: info.subfolder || "",
      type: info.type || "temp",
    });
    const controller = new AbortController();
    provider.activeController = controller;
    let blob;
    try {
      const resp = await fetch(`${provider.address}/view?${params.toString()}`, { signal: controller.signal });
      if (!resp.ok) {
        throw new Error(`Failed to download the ${label} from ComfyUI (HTTP ${resp.status}).`);
      }
      blob = await resp.blob();
    } catch (error) {
      if (provider.aborted || error?.name === "AbortError") throw new Error("Cutout preview canceled.");
      throw error;
    } finally {
      if (provider.activeController === controller) provider.activeController = null;
    }
    if (!blob || !blob.size) {
      throw new Error(`ComfyUI returned an empty ${label}.`);
    }
    return blob;
  };

  const cutouts = {};
  for (let i = 0; i < activeViews.length; i += 1) {
    const viewName = activeViews[i];
    const info = previewOutputs.cutoutsFound[viewName];
    const alignedInfo = previewOutputs.alignedFound[viewName] || null;
    onStatus?.(`Step 1: downloading ${viewName} cutout (${i + 1}/${activeViews.length})…`);
    onProgress?.(0.8 + ((i + 1) / activeViews.length) * 0.18);
    const blob = await fetchPreviewBlob(info, `${viewName} cutout`);
    const alignedOriginalBlob = alignedInfo
      ? await fetchPreviewBlob(alignedInfo, `${viewName} aligned original`)
      : null;
    cutouts[viewName] = {
      blob,
      alignedOriginalBlob,
      filename: info.filename,
      mimeType: blob.type || "image/png",
    };
  }

  onProgress?.(1);
  provider.log("info", `Cutout preview ready for ${activeViews.join(", ")}.`, {
    sizes: Object.fromEntries(Object.entries(cutouts).map(([k, v]) => [k, v.blob.size])),
  });
  return { cutouts, promptId, provider };
}
