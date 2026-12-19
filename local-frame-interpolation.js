import { ComfyNodeProgress, formatClock, formatProgressStatus, pickRunningProgressNode } from "./comfy-progress.js";

export class LocalInterpolationProvider {
  constructor({ address, engine, onLog }) {
    this.address = String(address || "http://127.0.0.1:8188").replace(/\/$/, "");
    this.engine = engine;
    this.onLog = typeof onLog === "function" ? onLog : () => {};
  }

  log(level, message, details) {
    try {
      this.onLog(level, message, details);
    } catch {
      // Logging must never break an export.
    }
  }

  async request(path, init, step) {
    try {
      return await fetch(`${this.address}${path}`, init);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.log("error", `Could not reach ComfyUI while ${step}.`, {
        address: this.address,
        path,
        error: reason,
      });
      throw new Error(
        `Could not reach ComfyUI at ${this.address} while ${step} (${reason}). ` +
        "Make sure ComfyUI is running: start it with start-local.bat and wait until it is ready, " +
        "then check that the ComfyUI address matches.",
      );
    }
  }

  async interpolateSequence(files, options, onStatus) {
    if (files.length < 2) {
      throw new Error("ComfyUI interpolation requires at least two images.");
    }
    if (this.engine === "FILM" && options.framesPerTransition > 1000) {
      throw new Error("FILM supports up to 1000 frames per transition. Reduce Seconds each or the frame rate.");
    }

    this.log("info", `ComfyUI ${this.engine} interpolation starting.`, {
      address: this.address,
      images: files.length,
      framesPerTransition: options.framesPerTransition,
      frameRate: options.frameRate,
      width: options.width,
      height: options.height,
    });

    const uploadedNames = [];
    for (let index = 0; index < files.length; index += 1) {
      onStatus(`Uploading image ${index + 1} of ${files.length}…`);
      const image = await prepareImage(files[index], options);
      const name = await this.uploadImage(image, index, files.length);
      uploadedNames.push(name);
    }
    this.log("info", "Uploaded images to ComfyUI.", { uploadedNames });

    const { workflow, outputNodeId } = createInterpolationWorkflow(uploadedNames, {
      engine: this.engine,
      multiplier: options.framesPerTransition,
      frameRate: options.frameRate,
    });
    this.log("info", "Built ComfyUI workflow.", { outputNodeId, workflow });

    onStatus(`Starting ${this.engine} interpolation…`);
    const clientId = createClientId();
    // Listen for live progress before submitting so no early events are missed.
    const monitor = new ComfyProgressMonitor(this.address, clientId, workflow, this.log.bind(this));
    await monitor.open();
    try {
      return await this.runWorkflow(workflow, outputNodeId, clientId, monitor, onStatus, options);
    } finally {
      monitor.close();
    }
  }

  async runWorkflow(workflow, outputNodeId, clientId, monitor, onStatus, options) {
    const promptResponse = await this.request("/prompt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: workflow, client_id: clientId }),
    }, "submitting the workflow");
    const promptText = await promptResponse.text();
    if (!promptResponse.ok) {
      const message = formatPromptError(promptResponse.status, promptText);
      this.log("error", `ComfyUI rejected the workflow (HTTP ${promptResponse.status}).`, {
        parsed: message,
        response: safeJson(promptText) ?? promptText,
      });
      throw new Error(message);
    }

    const promptResult = safeJson(promptText) || {};
    if (promptResult.node_errors && Object.keys(promptResult.node_errors).length) {
      this.log("warn", "ComfyUI reported node errors while accepting the workflow.", {
        parsed: formatPromptError(promptResponse.status, promptText),
        node_errors: promptResult.node_errors,
      });
    }
    const promptId = promptResult.prompt_id;
    if (!promptId) {
      this.log("error", "ComfyUI did not return a prompt ID.", { response: promptText });
      throw new Error("ComfyUI did not return a prompt ID.");
    }
    this.log("info", `ComfyUI accepted the workflow. Prompt ID: ${promptId}`, {
      clientId,
      liveProgress: monitor.connected ? "WebSocket connected" : "WebSocket unavailable; using /history and /queue polling",
    });
    monitor.setPromptId(promptId);

    const output = await this.waitForOutput(promptId, outputNodeId, onStatus, monitor, options);
    onStatus("Downloading interpolated MP4…");
    const params = new URLSearchParams({
      filename: output.filename,
      subfolder: output.subfolder || "",
      type: output.type || "output",
    });
    const response = await this.request(`/view?${params}`, undefined, "downloading the MP4");
    const contentType = response.headers.get("content-type") || "(none)";
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      this.log("error", `Could not download ComfyUI video (HTTP ${response.status}).`, {
        filename: output.filename,
        contentType,
        body,
      });
      throw new Error(`Could not download ComfyUI video: HTTP ${response.status} ${body}`.trim());
    }
    const blob = await response.blob();
    const header = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    const headerHex = bytesToHex(header);
    this.log("info", "Downloaded ComfyUI output.", {
      filename: output.filename,
      httpStatus: response.status,
      contentType,
      bytes: blob.size,
      first16Bytes: headerHex,
    });

    const problem = describeInvalidMp4(blob.size, header);
    if (problem) {
      this.log("error", `ComfyUI output is not a valid MP4: ${problem}`, {
        filename: output.filename,
        httpStatus: response.status,
        contentType,
        bytes: blob.size,
        first16Bytes: headerHex,
        firstBytesAsText: bytesToText(header),
      });
      throw new Error(
        `ComfyUI returned a file that is not a playable MP4 (${problem}; ${blob.size} bytes, ${contentType}). ` +
        "See the Log for details.",
      );
    }
    this.log("info", `Verified MP4 header (ftyp) on ${output.filename}.`);
    return new Blob([blob], { type: "video/mp4" });
  }

  async describeQueueState(promptId, entry, monitor) {
    const live = monitor ? monitor.snapshot() : {};
    let queueState = null;
    let queueCheckFailed = false;
    let queueCheckError;
    if (!entry) {
      try {
        const response = await fetch(`${this.address}/queue`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const queue = await response.json();
        queueState = locatePromptInQueue(queue, promptId);
      } catch (error) {
        queueCheckFailed = true;
        queueCheckError = error instanceof Error ? error.message : String(error);
      }
    }

    const nodeName = live.nodeName || null;
    const step = live.max > 0 ? ` (step ${live.value} of ${live.max})` : "";
    const progress = live.max > 0 ? Math.min(1, live.value / live.max) : null;
    const details = {
      queue: entry ? "in history" : (queueState || (queueCheckFailed ? "unknown" : "not listed")),
      node: live.nodeId ?? undefined,
      nodeType: nodeName || undefined,
      step: live.max > 0 ? `${live.value}/${live.max}` : undefined,
      liveProgress: monitor?.connected ? "websocket" : "polling",
    };

    if (queueState === "pending" && !live.started) {
      return {
        key: "pending",
        message: "Queued in ComfyUI (waiting for earlier job",
        progress,
        details,
        queueCheckFailed,
        queueCheckError,
      };
    }

    const running = Boolean(entry) || queueState === "running" || live.started;
    if (running) {
      const what = nodeName || `${this.engine} workflow`;
      return {
        key: `running:${live.nodeId ?? ""}`,
        liveDetail: live.live ? true : false,
        message: live.live
          ? `ComfyUI: ${formatProgressStatusSafe(live.live)}`
          : (nodeName
            ? `ComfyUI running ${what} (${step ? step.slice(2, -1) + ", " : ""}`
            : `ComfyUI is running the ${what} (`),
        progress,
        details,
        queueCheckFailed,
        queueCheckError,
      };
    }

    if (queueState === "pending") {
      return {
        key: "pending",
        message: "Queued in ComfyUI (waiting for earlier job",
        progress,
        details,
        queueCheckFailed,
        queueCheckError,
      };
    }

    return {
      key: queueCheckFailed ? "unknown" : "submitted",
      message: "ComfyUI accepted the workflow and is preparing to run it (",
      progress,
      details,
      queueCheckFailed,
      queueCheckError,
    };
  }

  async uploadImage(image, index, total) {
    const form = new FormData();
    form.append("image", image, `gooderer-${index + 1}.png`);
    form.append("overwrite", "true");
    const response = await this.request("/upload/image", {
      method: "POST",
      body: form,
    }, `uploading image ${index + 1} of ${total}`);
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      this.log("error", `Could not upload image ${index + 1} (HTTP ${response.status}).`, { body });
      throw new Error(`Could not upload image ${index + 1}: HTTP ${response.status} ${body}`.trim());
    }
    const result = await response.json();
    this.log("info", `Uploaded image ${index + 1} of ${total} as ${result.name}.`, {
      bytes: image.size,
      subfolder: result.subfolder,
      type: result.type,
    });
    return result.name;
  }

  async waitForOutput(promptId, outputNodeId, onStatus, monitor = null, options = {}) {
    const started = Date.now();
    const onProgress = typeof options.onProgress === "function" ? options.onProgress : null;
    let lastLogged = "";
    let lastLogAt = 0;
    let lastQueueCheckFailed = false;
    for (let attempt = 0; attempt < 900; attempt += 1) {
      const response = await this.request(`/history/${promptId}`, undefined, "checking interpolation progress");
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        this.log("error", `Could not read ComfyUI history (HTTP ${response.status}).`, { body });
        throw new Error(`Could not read ComfyUI history: HTTP ${response.status} ${body}`.trim());
      }
      const history = await response.json();
      const entry = history[promptId];
      if (entry) {
        if (entry.status?.status_str === "error") {
          const details = formatHistoryError(entry);
          this.log("error", "ComfyUI reported an interpolation error.", {
            summary: details,
            status: entry.status,
          });
          throw new Error(details);
        }
        const output = entry.outputs?.[outputNodeId];
        const candidates = [
          ...(Array.isArray(output?.videos) ? output.videos : []),
          ...(Array.isArray(output?.gifs) ? output.gifs : []),
        ];
        const mp4 = candidates.find((item) => /\.mp4$/i.test(item?.filename || ""));
        if (mp4) {
          this.log("info", `ComfyUI finished after ${Math.round((Date.now() - started) / 1000)} s.`, {
            output: mp4,
          });
          return mp4;
        }
        if (candidates.length || entry.status?.completed === true) {
          this.log("error", "ComfyUI finished without an interpolated MP4.", {
            outputNodeId,
            outputs: entry.outputs,
            status: entry.status,
          });
          const produced = candidates.map((item) => item?.filename).filter(Boolean).join(", ");
          throw new Error(produced
            ? `ComfyUI finished but produced ${produced} instead of an MP4. See the Log for details.`
            : "ComfyUI finished without an interpolated MP4. See the Log for details.");
        }
      }
      if (monitor?.executionError) {
        const details = formatExecutionError(monitor.executionError);
        this.log("error", "ComfyUI reported an interpolation error (live event).", {
          summary: details,
          event: monitor.executionError,
        });
        throw new Error(details);
      }

      if (!entry || (entry.status?.completed !== true && entry.status?.status_str !== "error")) {
        const state = await this.describeQueueState(promptId, entry, monitor);
        if (state.queueCheckFailed && !lastQueueCheckFailed) {
          this.log("warn", "Could not read the ComfyUI queue; continuing with /history checks.", state.queueCheckError);
        }
        lastQueueCheckFailed = state.queueCheckFailed;
        const elapsed = Math.round((Date.now() - started) / 1000);
        const separator = state.message.endsWith("(") || state.message.endsWith(", ") ? "" : ", ";
        const message = state.liveDetail
          ? state.message
          : `${state.message}${separator}${formatClock(elapsed * 1000)} elapsed)`;
        onStatus(message);
        if (onProgress && state.progress != null) onProgress(state.progress);
        // Log when the state changes, and otherwise at most every 15 seconds.
        if (state.key !== lastLogged || Date.now() - lastLogAt >= 15000) {
          this.log("info", `${message}…`, state.details);
          lastLogged = state.key;
          lastLogAt = Date.now();
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    this.log("error", "ComfyUI interpolation timed out after 15 minutes.", { promptId });
    throw new Error("ComfyUI interpolation timed out.");
  }

  async interrupt() {
    try {
      await fetch(`${this.address}/interrupt`, { method: "POST" });
      this.log("info", "Sent interrupt signal to ComfyUI.");
    } catch {
      // Best-effort interrupt when canceling.
    }
  }

  async fetchNodeInfo(nodeName) {
    const response = await this.request(`/object_info/${encodeURIComponent(nodeName)}`, undefined, `checking ComfyUI node ${nodeName}`);
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new Error(`Could not inspect ComfyUI node ${nodeName}: HTTP ${response.status}`);
    }
    const data = await response.json();
    return data && typeof data === "object" ? (data[nodeName] || null) : null;
  }

  async checkLtxvReady() {
    const nodeNames = [
      "CheckpointLoaderSimple",
      "CLIPLoader",
      "LTXVAddGuide",
      "LTXVCropGuides",
      "ManualSigmas",
    ];
    const entries = await Promise.all(nodeNames.map(async (name) => [name, await this.fetchNodeInfo(name)]));
    const objectInfo = Object.fromEntries(entries);
    const result = inspectLtxvPreflight(objectInfo);
    if (!result.ok) {
      this.log("error", result.message, {
        missingNodes: result.missingNodes,
        missingModels: result.missingModels,
      });
      throw new Error(result.message);
    }
    this.log("info", "Verified ComfyUI LTX-Video nodes and models.", {
      checkpoint: result.ckptName,
      textEncoder: result.clipName,
    });
    return result;
  }

  async waitForImageOutputs(promptId, outputNodeId, onStatus, monitor = null, options = {}) {
    const started = Date.now();
    const onProgress = typeof options.onProgress === "function" ? options.onProgress : null;
    const isCanceled = typeof options.isCanceled === "function" ? options.isCanceled : () => false;
    const statusPrefix = options.statusPrefix || "";
    let lastLogged = "";
    let lastLogAt = 0;
    let lastQueueCheckFailed = false;
    for (let attempt = 0; attempt < 900; attempt += 1) {
      if (isCanceled()) {
        await this.interrupt();
        throw new Error("Export canceled.");
      }
      const response = await this.request(`/history/${promptId}`, undefined, "checking AI motion progress");
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        this.log("error", `Could not read ComfyUI history (HTTP ${response.status}).`, { body });
        throw new Error(`Could not read ComfyUI history: HTTP ${response.status} ${body}`.trim());
      }
      const history = await response.json();
      const entry = history[promptId];
      if (entry) {
        if (entry.status?.status_str === "error") {
          const details = formatHistoryError(entry);
          this.log("error", "ComfyUI reported an AI motion error.", {
            summary: details,
            status: entry.status,
          });
          throw new Error(details);
        }
        const output = entry.outputs?.[outputNodeId];
        const images = Array.isArray(output?.images) ? output.images : [];
        if (images.length) {
          this.log("info", `${statusPrefix}ComfyUI generated ${images.length} frames in ${Math.round((Date.now() - started) / 1000)} s.`, {
            frames: images.length,
          });
          return images;
        }
        if (entry.status?.completed === true) {
          this.log("error", "ComfyUI finished without output frames.", {
            outputNodeId,
            outputs: entry.outputs,
            status: entry.status,
          });
          throw new Error("ComfyUI finished without generating any frames. See the Log for details.");
        }
      }
      if (monitor?.executionError) {
        const details = formatExecutionError(monitor.executionError);
        this.log("error", "ComfyUI reported an AI motion error (live event).", {
          summary: details,
          event: monitor.executionError,
        });
        throw new Error(details);
      }

      if (!entry || (entry.status?.completed !== true && entry.status?.status_str !== "error")) {
        const state = await this.describeQueueState(promptId, entry, monitor);
        if (state.queueCheckFailed && !lastQueueCheckFailed) {
          this.log("warn", "Could not read the ComfyUI queue; continuing with /history checks.", state.queueCheckError);
        }
        lastQueueCheckFailed = state.queueCheckFailed;
        const elapsed = Math.round((Date.now() - started) / 1000);
        const separator = state.message.endsWith("(") || state.message.endsWith(", ") ? "" : ", ";
        const message = state.liveDetail
          ? `${statusPrefix}${state.message}`
          : `${statusPrefix}${state.message}${separator}${formatClock(elapsed * 1000)} elapsed)`;
        onStatus(message);
        if (onProgress && state.progress != null) onProgress(state.progress);
        if (state.key !== lastLogged || Date.now() - lastLogAt >= 15000) {
          this.log("info", `${message}…`, state.details);
          lastLogged = state.key;
          lastLogAt = Date.now();
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    this.log("error", "ComfyUI AI motion timed out after 15 minutes.", { promptId });
    throw new Error("ComfyUI AI motion timed out.");
  }

  async downloadImageFrame(imageDescriptor) {
    const params = new URLSearchParams({
      filename: imageDescriptor.filename,
      subfolder: imageDescriptor.subfolder || "",
      type: imageDescriptor.type || "temp",
    });
    const response = await this.request(`/view?${params}`, undefined, "downloading a generated frame");
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`Could not download generated frame ${imageDescriptor.filename}: HTTP ${response.status} ${body}`.trim());
    }
    return response.blob();
  }

  async generateAiMotionFrames(files, options, onStatus) {
    if (files.length < 2) {
      throw new Error("AI motion requires at least two images.");
    }
    const isCanceled = typeof options.isCanceled === "function" ? options.isCanceled : () => false;
    const onProgress = typeof options.onProgress === "function" ? options.onProgress : null;

    onStatus("Checking ComfyUI AI motion models…");
    const ready = await this.checkLtxvReady();
    if (isCanceled()) throw new Error("Export canceled.");

    const { width: genWidth, height: genHeight } = computeLtxvDimensions(options.width, options.height);
    const motionMode = options.motionMode === "pairs" ? "pairs" : "continuous";
    const frameCount = computeLtxvFrameCount(options.seconds, options.frameRate);
    const totalPairs = files.length - 1;
    const steps = Number(options.steps) === 16 ? 16 : 8;
    const prompt = String(options.prompt || "").trim() || DEFAULT_AI_MOTION_PROMPT;
    const baseSeed = Number.isInteger(options.seed) ? options.seed : Math.floor(Math.random() * 1_000_000_000);

    const windows = motionMode === "continuous"
      ? planContinuousLtxvWindows(files.length, options.seconds, options.frameRate, 81)
      : null;
    const totalPasses = motionMode === "continuous" ? windows.length : totalPairs;

    this.log("info", "ComfyUI LTX-Video AI motion starting.", {
      address: this.address,
      motionMode,
      images: files.length,
      passes: totalPasses,
      requestedSize: `${options.width}x${options.height}`,
      generationSize: `${genWidth}x${genHeight}`,
      framesPerPair: frameCount,
      windows: windows ? windows.map((w) => ({ images: w.imageIndices.length, frameCount: w.frameCount })) : undefined,
      frameRate: options.frameRate,
      steps,
      prompt,
      checkpoint: ready.ckptName,
      textEncoder: ready.clipName,
      baseSeed,
    });

    const uploadedNames = [];
    for (let index = 0; index < files.length; index += 1) {
      if (isCanceled()) throw new Error("Export canceled.");
      onStatus(`Uploading image ${index + 1} of ${files.length}…`);
      const image = await prepareImage(files[index], {
        width: genWidth,
        height: genHeight,
        fit: options.fit,
        background: options.background,
      });
      const name = await this.uploadImage(image, index, files.length);
      uploadedNames.push(name);
    }

    const passFrameLists = [];
    for (let passIndex = 0; passIndex < totalPasses; passIndex += 1) {
      if (isCanceled()) throw new Error("Export canceled.");
      let statusPrefix;
      let workflow;
      let outputNodeId;
      let submitContext;

      if (motionMode === "continuous") {
        const win = windows[passIndex];
        const winImages = win.imageIndices.map((idx) => uploadedNames[idx]);
        statusPrefix = totalPasses === 1
          ? `Continuous pass (${winImages.length} keyframes): `
          : `Window ${passIndex + 1} of ${totalPasses} (${winImages.length} keyframes): `;
        ({ workflow, outputNodeId } = createLtxvMultiGuideWorkflow({
          images: winImages,
          width: genWidth,
          height: genHeight,
          frameCount: win.frameCount,
          frameRate: options.frameRate,
          prompt,
          steps,
          seed: baseSeed + passIndex,
          ckptName: ready.ckptName,
          clipName: ready.clipName,
        }));
        submitContext = `submitting continuous window ${passIndex + 1} of ${totalPasses}`;
        this.log("info", `${statusPrefix}Submitting continuous multi-keyframe LTX-Video workflow.`, {
          images: winImages,
          frameCount: win.frameCount,
          seed: baseSeed + passIndex,
        });
      } else {
        statusPrefix = `Pair ${passIndex + 1} of ${totalPairs}: `;
        ({ workflow, outputNodeId } = createLtxvFlf2vWorkflow({
          startImage: uploadedNames[passIndex],
          endImage: uploadedNames[passIndex + 1],
          width: genWidth,
          height: genHeight,
          frameCount,
          frameRate: options.frameRate,
          prompt,
          steps,
          seed: baseSeed + passIndex,
          ckptName: ready.ckptName,
          clipName: ready.clipName,
        }));
        submitContext = `submitting pair ${passIndex + 1} of ${totalPairs}`;
        this.log("info", `${statusPrefix}Submitting LTX-Video workflow.`, {
          startImage: uploadedNames[passIndex],
          endImage: uploadedNames[passIndex + 1],
          seed: baseSeed + passIndex,
        });
      }

      onStatus(`${statusPrefix}Starting LTX-Video…`);
      const clientId = createClientId();
      const monitor = new ComfyProgressMonitor(this.address, clientId, workflow, this.log.bind(this));
      await monitor.open();
      let imageDescriptors;
      try {
        const promptResponse = await this.request("/prompt", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prompt: workflow, client_id: clientId }),
        }, submitContext);
        const promptText = await promptResponse.text();
        if (!promptResponse.ok) {
          const message = formatPromptError(promptResponse.status, promptText);
          this.log("error", `ComfyUI rejected the AI motion workflow (HTTP ${promptResponse.status}).`, {
            parsed: message,
            response: safeJson(promptText) ?? promptText,
          });
          throw new Error(message);
        }
        const promptResult = safeJson(promptText) || {};
        const promptId = promptResult.prompt_id;
        if (!promptId) {
          throw new Error("ComfyUI did not return a prompt ID.");
        }
        monitor.setPromptId(promptId);
        imageDescriptors = await this.waitForImageOutputs(promptId, outputNodeId, onStatus, monitor, {
          statusPrefix,
          isCanceled,
          onProgress: (fraction) => {
            if (onProgress) onProgress((passIndex + fraction) / totalPasses);
          },
        });
      } finally {
        monitor.close();
      }

      if (isCanceled()) throw new Error("Export canceled.");
      onStatus(`${statusPrefix}Downloading ${imageDescriptors.length} frames…`);
      const blobs = [];
      for (let i = 0; i < imageDescriptors.length; i += 1) {
        if (isCanceled()) throw new Error("Export canceled.");
        blobs.push(await this.downloadImageFrame(imageDescriptors[i]));
      }
      passFrameLists.push(blobs);
      if (onProgress) onProgress((passIndex + 1) / totalPasses);
    }

    const frames = deduplicatePairFrames(passFrameLists);
    this.log("info", `Collected ${frames.length} stitched AI motion frames across ${totalPasses} ${motionMode === "continuous" ? "continuous pass(es)" : "pair(s)"}.`, {
      motionMode,
      generationSize: `${genWidth}x${genHeight}`,
      framesPerPair: frameCount,
      totalFrames: frames.length,
    });
    return {
      frames,
      width: genWidth,
      height: genHeight,
      frameCountPerPair: frameCount,
      pairs: totalPairs,
      passes: totalPasses,
      motionMode,
    };
  }
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function describeValue(value) {
  if (value == null) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function formatPromptError(status, text) {
  const data = safeJson(text);
  if (!data || typeof data !== "object") {
    return `ComfyUI prompt failed (HTTP ${status}): ${text || "no details"}`;
  }
  const lines = [`ComfyUI rejected the workflow (HTTP ${status}).`];
  const error = data.error;
  if (error && typeof error === "object") {
    lines.push(`Error: ${[error.type, error.message].filter(Boolean).join(": ") || describeValue(error)}`);
    if (error.details) lines.push(`Details: ${describeValue(error.details)}`);
  } else if (error) {
    lines.push(`Error: ${describeValue(error)}`);
  }
  const nodeErrors = data.node_errors && typeof data.node_errors === "object" ? data.node_errors : {};
  for (const [nodeId, nodeError] of Object.entries(nodeErrors)) {
    const label = nodeError?.class_type ? `Node ${nodeId} (${nodeError.class_type})` : `Node ${nodeId}`;
    const errors = Array.isArray(nodeError?.errors) ? nodeError.errors : [];
    if (!errors.length) lines.push(`${label}: ${describeValue(nodeError)}`);
    for (const item of errors) {
      const input = item?.extra_info?.input_name ? ` [input: ${item.extra_info.input_name}]` : "";
      lines.push(`${label}${input}: ${[item?.type, item?.message].filter(Boolean).join(": ")}`);
      if (item?.details) lines.push(`  Details: ${describeValue(item.details)}`);
    }
  }
  if (lines.length === 1) lines.push(text);
  return lines.join("\n");
}

export function formatHistoryError(entry) {
  const messages = Array.isArray(entry?.status?.messages) ? entry.status.messages : [];
  const lines = ["ComfyUI reported an interpolation error."];
  for (const message of messages) {
    const [type, payload] = Array.isArray(message) ? message : [null, message];
    if (type !== "execution_error" && type !== "execution_interrupted") continue;
    if (type === "execution_interrupted") lines.push("Execution was interrupted.");
    if (payload?.node_id != null || payload?.node_type) {
      lines.push(`Node: ${payload?.node_id ?? "?"} (${payload?.node_type || "unknown type"})`);
    }
    if (payload?.exception_type || payload?.exception_message) {
      lines.push(`${payload?.exception_type || "Exception"}: ${String(payload?.exception_message || "").trim()}`);
    }
    if (payload?.error && !payload?.exception_message) lines.push(`Error: ${describeValue(payload.error)}`);
    const traceback = Array.isArray(payload?.traceback)
      ? payload.traceback.join("")
      : (typeof payload?.traceback === "string" ? payload.traceback : "");
    if (traceback.trim()) {
      lines.push("Traceback:");
      lines.push(traceback.trimEnd());
    }
  }
  if (lines.length === 1) {
    const fallback = messages.map((message) => message?.[1]?.exception_message || message?.[1]?.error).filter(Boolean);
    lines.push(fallback.length ? fallback.join("\n") : describeValue(entry?.status || "No error details were returned."));
  }
  return lines.join("\n");
}

export function describeInvalidMp4(size, header) {
  if (!size) return "the file is empty (0 bytes)";
  if (header.length < 8) return `the file is too small to be an MP4 (${size} bytes)`;
  const brand = String.fromCharCode(header[4], header[5], header[6], header[7]);
  if (brand !== "ftyp") return "the file does not start with an MP4 'ftyp' header";
  return null;
}

function bytesToHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join(" ");
}

function bytesToText(bytes) {
  return [...bytes].map((byte) => (byte >= 32 && byte < 127 ? String.fromCharCode(byte) : ".")).join("");
}

async function prepareImage(file, options) {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = options.width;
  canvas.height = options.height;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) {
    bitmap.close();
    throw new Error("Could not prepare images for ComfyUI.");
  }
  context.fillStyle = options.background;
  context.fillRect(0, 0, canvas.width, canvas.height);
  const scale = options.fit === "cover"
    ? Math.max(canvas.width / bitmap.width, canvas.height / bitmap.height)
    : Math.min(canvas.width / bitmap.width, canvas.height / bitmap.height);
  const width = bitmap.width * scale;
  const height = bitmap.height * scale;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
  bitmap.close();
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error(`Could not prepare ${file.name} for ComfyUI.`));
    }, "image/png");
  });
}

export function createInterpolationWorkflow(uploadedNames, { engine, multiplier, frameRate }) {
  if (uploadedNames.length < 2) {
    throw new Error("ComfyUI interpolation requires at least two images.");
  }
  if (engine !== "RIFE" && engine !== "FILM") {
    throw new Error(`Unsupported interpolation engine: ${engine}`);
  }
  if (!Number.isInteger(multiplier) || multiplier < (engine === "FILM" ? 2 : 1)) {
    throw new Error(`${engine} interpolation requires a valid frame multiplier.`);
  }
  if (engine === "FILM" && multiplier > 1000) {
    throw new Error("FILM supports up to 1000 frames per transition. Reduce Seconds each or the frame rate.");
  }
  if (!Number.isFinite(frameRate) || frameRate <= 0) {
    throw new Error("ComfyUI interpolation requires a valid frame rate.");
  }

  const workflow = {};
  uploadedNames.forEach((name, index) => {
    const nodeId = String(index + 1);
    workflow[nodeId] = {
      class_type: "LoadImage",
      inputs: { image: name },
    };
  });

  let batchNodeId = "1";
  for (let index = 1; index < uploadedNames.length; index += 1) {
    const nodeId = String(uploadedNames.length + index);
    workflow[nodeId] = {
      class_type: "ImageBatch",
      inputs: {
        image1: [batchNodeId, 0],
        image2: [String(index + 1), 0],
      },
    };
    batchNodeId = nodeId;
  }

  const interpolationNodeId = String(uploadedNames.length * 2);
  const interpolationInputs = {
    frames: [batchNodeId, 0],
    clear_cache_after_n_frames: 2,
    multiplier,
  };
  if (engine === "RIFE") {
    Object.assign(interpolationInputs, {
      ckpt_name: "rife49.pth",
      fast_mode: true,
      ensemble: true,
      scale_factor: 1,
      dtype: "float32",
      torch_compile: false,
      batch_size: 1,
    });
  } else {
    interpolationInputs.ckpt_name = "film_net_fp32.pt";
  }
  workflow[interpolationNodeId] = {
    class_type: `${engine} VFI`,
    inputs: interpolationInputs,
  };

  const outputNodeId = String(uploadedNames.length * 2 + 1);
  workflow[outputNodeId] = {
    class_type: "VHS_VideoCombine",
    inputs: {
      images: [interpolationNodeId, 0],
      frame_rate: frameRate,
      loop_count: 0,
      filename_prefix: "Gooderer/interpolated",
      format: "video/h264-mp4",
      pix_fmt: "yuv420p",
      crf: 19,
      save_metadata: true,
      pingpong: false,
      save_output: true,
      trim_to_audio: false,
    },
  };
  return { workflow, outputNodeId };
}

export function createClientId() {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    // Fall through to the manual generator.
  }
  const random = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, "0");
  return `${random()}${random()}-${random()}-4${random().slice(1)}-${random()}-${random()}${random()}${random()}`;
}

export function comfyWebSocketUrl(address, clientId) {
  const url = new URL(address);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = `${url.pathname.replace(/\/$/, "")}/ws`;
  url.search = `?clientId=${encodeURIComponent(clientId)}`;
  return url.toString();
}

export function locatePromptInQueue(queue, promptId) {
  const has = (list) => Array.isArray(list) && list.some((item) => Array.isArray(item) && String(item[1]) === String(promptId));
  if (has(queue?.queue_running)) return "running";
  if (has(queue?.queue_pending)) return "pending";
  return null;
}

export function formatExecutionError(data) {
  const lines = ["ComfyUI reported an interpolation error."];
  if (data?.node_id != null || data?.node_type) {
    lines.push(`Node: ${data?.node_id ?? "?"} (${data?.node_type || "unknown type"})`);
  }
  if (data?.exception_type || data?.exception_message) {
    lines.push(`${data?.exception_type || "Exception"}: ${String(data?.exception_message || "").trim()}`);
  }
  const traceback = Array.isArray(data?.traceback)
    ? data.traceback.join("")
    : (typeof data?.traceback === "string" ? data.traceback : "");
  if (traceback.trim()) {
    lines.push("Traceback:");
    lines.push(traceback.trimEnd());
  }
  return lines.join("\n");
}

function formatProgressStatusSafe(snapshot) {
  return formatProgressStatus(snapshot);
}

// Tracks live ComfyUI WebSocket events for one prompt. Polling /history and
// /queue remains the source of truth; this only adds node names and step counts.
class ComfyProgressMonitor {
  constructor(address, clientId, workflow, log) {
    this.address = address;
    this.clientId = clientId;
    this.workflow = workflow || {};
    this.log = log;
    this.socket = null;
    this.connected = false;
    this.promptId = null;
    this.pendingEvents = [];
    this.nodeId = null;
    this.nodeName = null;
    this.value = 0;
    this.max = 0;
    this.started = false;
    this.executionError = null;
    this.lastNodeLogged = null;
    this.tracker = new ComfyNodeProgress(this.workflow);
  }

  open(timeoutMs = 3000) {
    if (typeof WebSocket !== "function") {
      this.log("warn", "WebSocket is not available in this browser; using ComfyUI polling for progress.");
      return Promise.resolve(false);
    }
    const url = comfyWebSocketUrl(this.address, this.clientId);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ok);
      };
      const timer = setTimeout(() => {
        this.log("warn", "ComfyUI live progress connection timed out; using /history and /queue polling.", { url });
        finish(false);
      }, timeoutMs);
      try {
        this.socket = new WebSocket(url);
      } catch (error) {
        this.log("warn", "Could not open the ComfyUI live progress connection; using polling.", {
          url,
          error: error instanceof Error ? error.message : String(error),
        });
        finish(false);
        return;
      }
      this.socket.addEventListener("open", () => {
        this.connected = true;
        this.log("info", "Connected to ComfyUI live progress.", { url });
        finish(true);
      });
      this.socket.addEventListener("message", (event) => this.handleMessage(event.data));
      this.socket.addEventListener("error", () => {
        if (!this.connected) {
          this.log("warn", "ComfyUI live progress connection failed; using /history and /queue polling.", { url });
        }
        this.connected = false;
        finish(false);
      });
      this.socket.addEventListener("close", () => {
        if (this.connected) {
          this.log("info", "ComfyUI live progress connection closed; continuing with /history and /queue polling.");
        }
        this.connected = false;
        finish(false);
      });
    });
  }

  setPromptId(promptId) {
    this.promptId = String(promptId);
    const queued = this.pendingEvents;
    this.pendingEvents = [];
    queued.forEach((event) => this.handleEvent(event));
  }

  async handleMessage(data) {
    if (typeof data !== "string") return; // Binary preview frames are ignored.
    const message = safeJson(data);
    if (!message || typeof message !== "object") return;
    if (!this.promptId) {
      this.pendingEvents.push(message);
      return;
    }
    this.handleEvent(message);
  }

  handleEvent(message) {
    const data = message.data || {};
    const eventPrompt = data.prompt_id != null ? String(data.prompt_id) : null;
    if (eventPrompt && eventPrompt !== this.promptId) return;

    if (message.type === "executing") {
      if (!eventPrompt) return;
      this.started = true;
      if (data.node == null) return; // Prompt finished executing.
      this.setNode(String(data.node));
      return;
    }
    if (message.type === "progress") {
      this.started = true;
      const progressNode = data.node != null ? String(data.node) : this.nodeId;
      if (progressNode != null && progressNode !== this.nodeId) this.setNode(progressNode);
      this.value = Number(data.value) || 0;
      this.max = Number(data.max) || 0;
      this.tracker.setProgress(this.value, this.max, this.nodeId);
      return;
    }
    if (message.type === "progress_state") {
      if (eventPrompt && eventPrompt !== this.promptId) return;
      const running = pickRunningProgressNode(data.nodes);
      if (!running) return;
      this.started = true;
      const id = running.node_id ?? running.real_node_id ?? running.display_node_id;
      if (id == null) return;
      if (String(id) !== this.nodeId) this.setNode(String(id));
      if (Number(running.max) > 0) {
        this.value = Number(running.value) || 0;
        this.max = Number(running.max) || 0;
        this.tracker.setProgress(this.value, this.max, this.nodeId);
      }
      return;
    }
    if (message.type === "execution_error") {
      if (!eventPrompt) return;
      this.executionError = data;
      return;
    }
    if (message.type === "execution_interrupted") {
      if (!eventPrompt) return;
      this.executionError = { ...data, exception_message: data.exception_message || "Execution was interrupted." };
    }
  }

  setNode(nodeId) {
    this.nodeId = nodeId;
    this.nodeName = this.workflow[nodeId]?.class_type || `node ${nodeId}`;
    this.value = 0;
    this.max = 0;
    // New node: reset the per-node timer and rolling step rate.
    this.tracker.setNode(nodeId);
    if (this.lastNodeLogged !== nodeId) {
      this.lastNodeLogged = nodeId;
      this.log("info", `ComfyUI running ${this.nodeName}…`, { node: nodeId });
    }
  }

  snapshot() {
    return {
      nodeId: this.nodeId,
      nodeName: this.nodeName,
      value: this.value,
      max: this.max,
      started: this.started,
      live: this.nodeId != null ? this.tracker.snapshot() : null,
    };
  }

  close() {
    const socket = this.socket;
    this.socket = null;
    this.connected = false;
    if (!socket) return;
    try {
      socket.close();
    } catch {
      // Already closed.
    }
  }
}


export const LTXV_CHECKPOINT = "ltxv-2b-0.9.8-distilled.safetensors";
export const LTXV_TEXT_ENCODERS = [
  "t5xxl_fp8_e4m3fn.safetensors",
  "t5xxl_fp16.safetensors",
];
export const LTXV_DISTILLED_SIGMAS = "1.0000, 0.9937, 0.9875, 0.9812, 0.9750, 0.9094, 0.7250, 0.4219, 0.0000";
export const DEFAULT_AI_MOTION_PROMPT = "smooth natural continuous motion, steady camera, consistent lighting";
export const DEFAULT_AI_MOTION_NEGATIVE = "low quality, worst quality, deformed, distorted, flicker, jitter, abrupt jump, morphing artifacts";

function roundToMultiple(value, multiple, min) {
  const rounded = Math.round(value / multiple) * multiple;
  return Math.max(min, rounded);
}

export function computeLtxvDimensions(width, height, { maxLongEdge = 768, maxPixels = 768 * 512 } = {}) {
  const srcW = Math.max(32, Number(width) || 768);
  const srcH = Math.max(32, Number(height) || 512);
  let scale = Math.min(1, maxLongEdge / Math.max(srcW, srcH));
  let w = srcW * scale;
  let h = srcH * scale;
  if (w * h > maxPixels) {
    const areaScale = Math.sqrt(maxPixels / (w * h));
    w *= areaScale;
    h *= areaScale;
  }
  let outW = roundToMultiple(w, 32, 256);
  let outH = roundToMultiple(h, 32, 256);
  while (outW * outH > maxPixels && (outW > 256 || outH > 256)) {
    if (outW === outH && outW > 256) {
      outW -= 32;
      outH -= 32;
    } else if (outW >= outH && outW > 256) outW -= 32;
    else if (outH > 256) outH -= 32;
    else break;
  }
  return { width: outW, height: outH };
}

export function computeLtxvFrameCount(seconds, fps, { minFrames = 9, maxFrames = 65 } = {}) {
  const raw = Math.round((Number(seconds) || 2) * (Number(fps) || 24));
  const clamped = Math.max(minFrames, Math.min(maxFrames, raw));
  // LTX-Video requires 8*k + 1 frames.
  const k = Math.max(1, Math.round((clamped - 1) / 8));
  return Math.min(maxFrames, Math.max(minFrames, k * 8 + 1));
}

export function deduplicatePairFrames(pairFrameLists) {
  const combined = [];
  for (let pairIndex = 0; pairIndex < pairFrameLists.length; pairIndex += 1) {
    const frames = pairFrameLists[pairIndex];
    if (!Array.isArray(frames) || !frames.length) continue;
    const start = pairIndex === 0 ? 0 : 1;
    for (let i = start; i < frames.length; i += 1) {
      combined.push(frames[i]);
    }
  }
  return combined;
}

function extractComboChoices(nodeInfo, inputName) {
  const entry = nodeInfo?.input?.required?.[inputName] || nodeInfo?.input?.optional?.[inputName];
  if (!Array.isArray(entry) || !entry.length) return [];
  const first = entry[0];
  if (Array.isArray(first)) return first.map(String);
  return [];
}

export function inspectLtxvPreflight(objectInfo) {
  const requiredNodes = [
    "CheckpointLoaderSimple",
    "CLIPLoader",
    "LTXVAddGuide",
    "LTXVCropGuides",
    "ManualSigmas",
  ];
  const missingNodes = requiredNodes.filter((name) => !objectInfo?.[name]);
  if (missingNodes.length) {
    return {
      ok: false,
      ckptName: null,
      clipName: null,
      missingNodes,
      missingModels: [],
      message:
        `Your local ComfyUI installation is missing required LTX-Video node(s): ${missingNodes.join(", ")}. ` +
        "Update ComfyUI (or re-run install.bat) and restart start-local.bat.",
    };
  }

  const checkpoints = extractComboChoices(objectInfo.CheckpointLoaderSimple, "ckpt_name");
  const textEncoders = extractComboChoices(objectInfo.CLIPLoader, "clip_name");
  const ckptName = checkpoints.find((name) => name === LTXV_CHECKPOINT || name.endsWith(`/${LTXV_CHECKPOINT}`) || name.endsWith(`\\${LTXV_CHECKPOINT}`)) || null;
  let clipName = null;
  for (const preferred of LTXV_TEXT_ENCODERS) {
    const match = textEncoders.find((name) => name === preferred || name.endsWith(`/${preferred}`) || name.endsWith(`\\${preferred}`));
    if (match) {
      clipName = match;
      break;
    }
  }

  const missingModels = [];
  if (!ckptName) missingModels.push(LTXV_CHECKPOINT);
  if (!clipName) missingModels.push(LTXV_TEXT_ENCODERS[0]);

  if (missingModels.length) {
    return {
      ok: false,
      ckptName,
      clipName,
      missingNodes: [],
      missingModels,
      message:
        `AI motion model file(s) not found in ComfyUI: ${missingModels.join(", ")}. ` +
        "Download them once from your Gooderer folder with: " +
        "powershell -ExecutionPolicy Bypass -File download-models.ps1 -AiMotion " +
        "(then restart ComfyUI or refresh).",
    };
  }

  return {
    ok: true,
    ckptName,
    clipName,
    missingNodes: [],
    missingModels: [],
    message: null,
  };
}

export function createLtxvFlf2vWorkflow({
  startImage,
  endImage,
  width,
  height,
  frameCount,
  frameRate,
  prompt = DEFAULT_AI_MOTION_PROMPT,
  negativePrompt = DEFAULT_AI_MOTION_NEGATIVE,
  steps = 8,
  seed = 42,
  ckptName = LTXV_CHECKPOINT,
  clipName = LTXV_TEXT_ENCODERS[0],
}) {
  if (!startImage || !endImage) {
    throw new Error("LTX-Video FLF2V workflow requires both startImage and endImage.");
  }
  if (!Number.isInteger(width) || width < 64 || width % 32 !== 0) {
    throw new Error("LTX-Video width must be a positive multiple of 32.");
  }
  if (!Number.isInteger(height) || height < 64 || height % 32 !== 0) {
    throw new Error("LTX-Video height must be a positive multiple of 32.");
  }
  if (!Number.isInteger(frameCount) || frameCount < 9 || (frameCount - 1) % 8 !== 0) {
    throw new Error("LTX-Video frameCount must be 8*k + 1 (at least 9).");
  }
  if (!Number.isFinite(frameRate) || frameRate <= 0) {
    throw new Error("LTX-Video requires a valid frame rate.");
  }

  const normalizedSteps = Number(steps) === 16 ? 16 : 8;
  const sigmasNode = normalizedSteps === 8
    ? {
        class_type: "ManualSigmas",
        inputs: {
          sigmas: LTXV_DISTILLED_SIGMAS,
        },
      }
    : {
        class_type: "LTXVScheduler",
        inputs: {
          steps: normalizedSteps,
          max_shift: 2.05,
          base_shift: 0.95,
          stretch: true,
          terminal: 0.1,
          latent: ["10", 2],
        },
      };

  const workflow = {
    "1": {
      class_type: "CheckpointLoaderSimple",
      inputs: {
        ckpt_name: ckptName,
      },
    },
    "2": {
      class_type: "CLIPLoader",
      inputs: {
        clip_name: clipName,
        type: "ltxv",
        device: "cpu",
      },
    },
    "3": {
      class_type: "CLIPTextEncode",
      inputs: {
        clip: ["2", 0],
        text: String(prompt || DEFAULT_AI_MOTION_PROMPT),
      },
    },
    "4": {
      class_type: "CLIPTextEncode",
      inputs: {
        clip: ["2", 0],
        text: String(negativePrompt || DEFAULT_AI_MOTION_NEGATIVE),
      },
    },
    "5": {
      class_type: "LTXVConditioning",
      inputs: {
        positive: ["3", 0],
        negative: ["4", 0],
        frame_rate: Number(frameRate),
      },
    },
    "6": {
      class_type: "LoadImage",
      inputs: {
        image: startImage,
      },
    },
    "7": {
      class_type: "LoadImage",
      inputs: {
        image: endImage,
      },
    },
    "8": {
      class_type: "EmptyLTXVLatentVideo",
      inputs: {
        width,
        height,
        length: frameCount,
        batch_size: 1,
      },
    },
    "9": {
      class_type: "LTXVAddGuide",
      inputs: {
        positive: ["5", 0],
        negative: ["5", 1],
        vae: ["1", 2],
        latent: ["8", 0],
        image: ["6", 0],
        frame_idx: 0,
        strength: 1.0,
      },
    },
    "10": {
      class_type: "LTXVAddGuide",
      inputs: {
        positive: ["9", 0],
        negative: ["9", 1],
        vae: ["1", 2],
        latent: ["9", 2],
        image: ["7", 0],
        frame_idx: -1,
        strength: 1.0,
      },
    },
    "11": {
      class_type: "KSamplerSelect",
      inputs: {
        sampler_name: "euler",
      },
    },
    "12": sigmasNode,
    "13": {
      class_type: "SamplerCustom",
      inputs: {
        model: ["1", 0],
        add_noise: true,
        noise_seed: Number.isInteger(seed) ? seed : 42,
        cfg: 1.0,
        positive: ["10", 0],
        negative: ["10", 1],
        sampler: ["11", 0],
        sigmas: ["12", 0],
        latent_image: ["10", 2],
      },
    },
    "14": {
      class_type: "LTXVCropGuides",
      inputs: {
        positive: ["10", 0],
        negative: ["10", 1],
        latent: ["13", 0],
      },
    },
    "15": {
      class_type: "VAEDecode",
      inputs: {
        samples: ["14", 2],
        vae: ["1", 2],
      },
    },
    "16": {
      class_type: "PreviewImage",
      inputs: {
        images: ["15", 0],
      },
    },
  };

  return { workflow, outputNodeId: "16" };
}


export function planContinuousLtxvWindows(totalImages, secondsPerPair, fps, maxWindowFrames = 81) {
  const n = Math.floor(Number(totalImages) || 0);
  if (n < 2) {
    throw new Error("Continuous LTX-Video requires at least two images.");
  }
  const safeMax = Math.max(9, Math.floor((Math.min(81, Number(maxWindowFrames) || 81) - 1) / 8) * 8 + 1);
  const framesPerStep = Math.max(4, Math.round((Number(secondsPerPair) || 2) * (Number(fps) || 24)));

  const snapFrameCount = (raw) => {
    const clamped = Math.max(9, Math.min(safeMax, raw));
    const k = Math.max(1, Math.round((clamped - 1) / 8));
    return Math.min(safeMax, Math.max(9, k * 8 + 1));
  };

  const totalIntervals = n - 1;
  const totalRaw = totalIntervals * framesPerStep + 1;
  if (totalRaw <= safeMax) {
    const imageIndices = [];
    for (let i = 0; i < n; i += 1) imageIndices.push(i);
    return [{
      startImageIndex: 0,
      endImageIndex: n - 1,
      imageIndices,
      frameCount: snapFrameCount(totalRaw),
    }];
  }

  const maxStepsPerWindow = Math.max(1, Math.floor((safeMax - 1) / framesPerStep));
  const windows = [];
  let start = 0;
  while (start < n - 1) {
    const end = Math.min(n - 1, start + maxStepsPerWindow);
    const imageIndices = [];
    for (let i = start; i <= end; i += 1) imageIndices.push(i);
    const raw = (end - start) * framesPerStep + 1;
    windows.push({
      startImageIndex: start,
      endImageIndex: end,
      imageIndices,
      frameCount: snapFrameCount(raw),
    });
    start = end;
  }
  return windows;
}

export function createLtxvMultiGuideWorkflow({
  images,
  width,
  height,
  frameCount,
  frameRate,
  prompt = DEFAULT_AI_MOTION_PROMPT,
  negativePrompt = DEFAULT_AI_MOTION_NEGATIVE,
  steps = 8,
  seed = 42,
  ckptName = LTXV_CHECKPOINT,
  clipName = LTXV_TEXT_ENCODERS[0],
  guideStrength = 1.0,
}) {
  if (!Array.isArray(images) || images.length < 2) {
    throw new Error("LTX-Video multi-guide workflow requires at least 2 images.");
  }
  if (images.some((img) => !img)) {
    throw new Error("LTX-Video multi-guide workflow received an empty image name.");
  }
  if (!Number.isInteger(width) || width < 64 || width % 32 !== 0) {
    throw new Error("LTX-Video width must be a positive multiple of 32.");
  }
  if (!Number.isInteger(height) || height < 64 || height % 32 !== 0) {
    throw new Error("LTX-Video height must be a positive multiple of 32.");
  }
  if (!Number.isInteger(frameCount) || frameCount < 9 || frameCount > 81 || (frameCount - 1) % 8 !== 0) {
    throw new Error("LTX-Video frameCount must be 8*k + 1 between 9 and 81.");
  }
  if (!Number.isFinite(frameRate) || frameRate <= 0) {
    throw new Error("LTX-Video requires a valid frame rate.");
  }

  const normalizedSteps = Number(steps) === 16 ? 16 : 8;
  const strength = Number.isFinite(guideStrength) ? Math.max(0.1, Math.min(1.0, guideStrength)) : 1.0;

  const workflow = {
    "1": {
      class_type: "CheckpointLoaderSimple",
      inputs: {
        ckpt_name: ckptName,
      },
    },
    "2": {
      class_type: "CLIPLoader",
      inputs: {
        clip_name: clipName,
        type: "ltxv",
        device: "cpu",
      },
    },
    "3": {
      class_type: "CLIPTextEncode",
      inputs: {
        clip: ["2", 0],
        text: String(prompt || DEFAULT_AI_MOTION_PROMPT),
      },
    },
    "4": {
      class_type: "CLIPTextEncode",
      inputs: {
        clip: ["2", 0],
        text: String(negativePrompt || DEFAULT_AI_MOTION_NEGATIVE),
      },
    },
    "5": {
      class_type: "LTXVConditioning",
      inputs: {
        positive: ["3", 0],
        negative: ["4", 0],
        frame_rate: Number(frameRate),
      },
    },
    "6": {
      class_type: "EmptyLTXVLatentVideo",
      inputs: {
        width,
        height,
        length: frameCount,
        batch_size: 1,
      },
    },
  };

  let nextId = 7;
  let prevPositive = ["5", 0];
  let prevNegative = ["5", 1];
  let prevLatent = ["6", 0];

  const count = images.length;
  for (let k = 0; k < count; k += 1) {
    const loadId = String(nextId++);
    const guideId = String(nextId++);
    workflow[loadId] = {
      class_type: "LoadImage",
      inputs: {
        image: images[k],
      },
    };
    let frameIdx;
    if (k === 0) {
      frameIdx = 0;
    } else if (k === count - 1) {
      frameIdx = -1;
    } else {
      frameIdx = Math.max(1, Math.min(frameCount - 2, Math.round((k / (count - 1)) * (frameCount - 1))));
    }
    workflow[guideId] = {
      class_type: "LTXVAddGuide",
      inputs: {
        positive: prevPositive,
        negative: prevNegative,
        vae: ["1", 2],
        latent: prevLatent,
        image: [loadId, 0],
        frame_idx: frameIdx,
        strength,
      },
    };
    prevPositive = [guideId, 0];
    prevNegative = [guideId, 1];
    prevLatent = [guideId, 2];
  }

  const samplerSelectId = String(nextId++);
  const sigmasId = String(nextId++);
  const samplerCustomId = String(nextId++);
  const cropId = String(nextId++);
  const decodeId = String(nextId++);
  const previewId = String(nextId++);

  workflow[samplerSelectId] = {
    class_type: "KSamplerSelect",
    inputs: {
      sampler_name: "euler",
    },
  };

  workflow[sigmasId] = normalizedSteps === 8
    ? {
        class_type: "ManualSigmas",
        inputs: {
          sigmas: LTXV_DISTILLED_SIGMAS,
        },
      }
    : {
        class_type: "LTXVScheduler",
        inputs: {
          steps: normalizedSteps,
          max_shift: 2.05,
          base_shift: 0.95,
          stretch: true,
          terminal: 0.1,
          latent: prevLatent,
        },
      };

  workflow[samplerCustomId] = {
    class_type: "SamplerCustom",
    inputs: {
      model: ["1", 0],
      add_noise: true,
      noise_seed: Number.isInteger(seed) ? seed : 42,
      cfg: 1.0,
      positive: prevPositive,
      negative: prevNegative,
      sampler: [samplerSelectId, 0],
      sigmas: [sigmasId, 0],
      latent_image: prevLatent,
    },
  };

  workflow[cropId] = {
    class_type: "LTXVCropGuides",
    inputs: {
      positive: prevPositive,
      negative: prevNegative,
      latent: [samplerCustomId, 0],
    },
  };

  workflow[decodeId] = {
    class_type: "VAEDecode",
    inputs: {
      samples: [cropId, 2],
      vae: ["1", 2],
    },
  };

  workflow[previewId] = {
    class_type: "PreviewImage",
    inputs: {
      images: [decodeId, 0],
    },
  };

  return { workflow, outputNodeId: previewId };
}
