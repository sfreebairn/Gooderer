export class LocalInterpolationProvider {
  constructor({ address, engine, workflow }) {
    this.address = String(address || "http://127.0.0.1:8188").replace(/\/$/, "");
    this.engine = engine;
    this.workflow = workflow;
  }

  async interpolateSequence(files, options, onStatus) {
    if (!this.workflow) {
      throw new Error(`Load a ${this.engine} API workflow JSON before exporting.`);
    }

    const uploadedNames = [];
    for (let index = 0; index < files.length; index += 1) {
      onStatus(`Uploading image ${index + 1} of ${files.length}…`);
      const name = await uploadImage(this.address, files[index], index);
      uploadedNames.push(name);
    }

    const workflow = substitutePlaceholders(this.workflow, {
      "{{INPUT_IMAGES}}": uploadedNames,
      "{{FRAME_COUNT}}": options.framesPerTransition,
      "{{FPS}}": options.fps,
      "{{WIDTH}}": options.width,
      "{{HEIGHT}}": options.height,
      "{{OUTPUT_FILENAME}}": options.filename.replace(/\.mp4$/i, ""),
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

    const output = await waitForOutput(this.address, promptId, onStatus);
    if (!output) throw new Error("ComfyUI finished without a video output.");

    onStatus("Downloading interpolated MP4…");
    const params = new URLSearchParams({
      filename: output.filename,
      subfolder: output.subfolder || "",
      type: output.type || "output",
    });
    const videoResponse = await fetch(`${this.address}/view?${params}`);
    if (!videoResponse.ok) {
      throw new Error(`Could not download ComfyUI output: ${await videoResponse.text()}`);
    }
    return videoResponse.blob();
  }
}

async function uploadImage(address, file, index) {
  const form = new FormData();
  form.append("image", file, `gooderer-${index + 1}-${file.name}`);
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

function substitutePlaceholders(value, replacements) {
  if (Array.isArray(value)) {
    return value.flatMap((entry) => {
      if (typeof entry === "string" && replacements[entry]) {
        const replacement = replacements[entry];
        return Array.isArray(replacement) ? replacement : [replacement];
      }
      return [substitutePlaceholders(entry, replacements)];
    });
  }
  if (typeof value === "object" && value !== null) {
    const copy = {};
    for (const [key, entry] of Object.entries(value)) {
      copy[key] = substitutePlaceholders(entry, replacements);
    }
    return copy;
  }
  if (typeof value === "string") {
    if (Object.prototype.hasOwnProperty.call(replacements, value)) {
      return replacements[value];
    }
    for (const [placeholder, replacement] of Object.entries(replacements)) {
      if (value === placeholder) return replacement;
      if (typeof replacement === "string" || typeof replacement === "number") {
        value = value.replaceAll(placeholder, String(replacement));
      }
    }
  }
  return value;
}

async function waitForOutput(address, promptId, onStatus) {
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
      for (const nodeOutput of Object.values(entry.outputs || {})) {
        for (const image of nodeOutput.images || []) {
          if (/\.mp4$/i.test(image.filename || "") || /mp4/i.test(image.format || "")) {
            return image;
          }
        }
        for (const video of nodeOutput.videos || []) {
          if (video.filename) return video;
        }
        if (nodeOutput.gifs?.length) return nodeOutput.gifs[0];
      }
      if (entry.status?.completed === true) return null;
    }
    if (attempt % 10 === 0) onStatus("Waiting for ComfyUI interpolation…");
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error("ComfyUI interpolation timed out.");
}
