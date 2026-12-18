export class LocalInterpolationProvider {
  constructor({ address, engine }) {
    this.address = String(address || "http://127.0.0.1:8188").replace(/\/$/, "");
    this.engine = engine;
  }

  async interpolateSequence(files, options, onStatus) {
    if (files.length < 2) {
      throw new Error("ComfyUI interpolation requires at least two images.");
    }
    if (this.engine === "FILM" && options.framesPerTransition > 1000) {
      throw new Error("FILM supports up to 1000 frames per transition. Reduce Seconds each or the frame rate.");
    }

    const uploadedNames = [];
    for (let index = 0; index < files.length; index += 1) {
      onStatus(`Uploading image ${index + 1} of ${files.length}…`);
      const image = await prepareImage(files[index], options);
      const name = await uploadImage(this.address, image, index);
      uploadedNames.push(name);
    }

    const { workflow, outputNodeId } = createInterpolationWorkflow(uploadedNames, {
      engine: this.engine,
      multiplier: options.framesPerTransition,
      frameRate: options.frameRate,
    });

    onStatus(`Starting ${this.engine} interpolation…`);
    const promptResponse = await fetch(`${this.address}/prompt`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: workflow }),
    });
    if (!promptResponse.ok) {
      throw new Error(`ComfyUI prompt failed: ${await promptResponse.text()}`);
    }

    const { prompt_id: promptId } = await promptResponse.json();
    if (!promptId) throw new Error("ComfyUI did not return a prompt ID.");

    const output = await waitForOutput(this.address, promptId, outputNodeId, onStatus);
    onStatus("Downloading interpolated MP4…");
    const params = new URLSearchParams({
      filename: output.filename,
      subfolder: output.subfolder || "",
      type: output.type || "output",
    });
    const response = await fetch(`${this.address}/view?${params}`);
    if (!response.ok) {
      throw new Error(`Could not download ComfyUI video: ${await response.text()}`);
    }
    return response.blob();
  }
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

async function uploadImage(address, image, index) {
  const form = new FormData();
  form.append("image", image, `gooderer-${index + 1}.png`);
  form.append("overwrite", "true");
  const response = await fetch(`${address}/upload/image`, {
    method: "POST",
    body: form,
  });
  if (!response.ok) {
    throw new Error(`Could not upload image ${index + 1}: ${await response.text()}`);
  }
  const result = await response.json();
  return result.name;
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
      pingpong: false,
      save_output: true,
    },
  };
  return { workflow, outputNodeId };
}

async function waitForOutput(address, promptId, outputNodeId, onStatus) {
  for (let attempt = 0; attempt < 900; attempt += 1) {
    const response = await fetch(`${address}/history/${promptId}`);
    if (!response.ok) {
      throw new Error(`Could not read ComfyUI history: ${await response.text()}`);
    }
    const history = await response.json();
    const entry = history[promptId];
    if (entry) {
      if (entry.status?.status_str === "error") {
        const messages = entry.status.messages?.map((message) => message[1]?.error).filter(Boolean);
        throw new Error(messages?.length ? messages.join("\n") : "ComfyUI reported an interpolation error.");
      }
      const output = entry.outputs?.[outputNodeId];
      const videos = output?.videos || output?.gifs;
      if (videos?.length) return videos[0];
      if (entry.status?.completed === true) {
        throw new Error("ComfyUI finished without an interpolated MP4.");
      }
    }
    if (attempt % 10 === 0) onStatus("Waiting for ComfyUI interpolation…");
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error("ComfyUI interpolation timed out.");
}
