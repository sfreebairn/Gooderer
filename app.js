import { Muxer, ArrayBufferTarget } from "./vendor/mp4-muxer.mjs";
import {
  DEFAULT_AI_MOTION_PROMPT,
  LocalInterpolationProvider,
  computeLtxvDimensions,
  computeLtxvFrameCount,
} from "./local-frame-interpolation.js";
import {
  cleanupActive,
  describeCleanupReport,
  normalizeCleanupStrength,
  processFrameSequence,
} from "./frame-cleanup.js";
import {
  CHARACTER_3D_VIEWS,
  LocalCharacter3dProvider,
  prepareViewImageCanvas,
  runBackgroundRemovalPreview,
} from "./local-character-3d.js";
import { GlbViewer } from "./glb-viewer.js";

const addBtn = document.querySelector("#add-btn");
const fileInput = document.querySelector("#file-input");
const dropZone = document.querySelector("#drop-zone");
const stage = document.querySelector("#stage");
const preview = document.querySelector("#preview");
const stageEmpty = document.querySelector("#stage-empty");
const strip = document.querySelector("#strip");
const summary = document.querySelector("#summary");
const secondsInput = document.querySelector("#seconds");
const fpsInput = document.querySelector("#fps");
const sizeInput = document.querySelector("#size");
const sizeNote = document.querySelector("#size-note");
const fitInput = document.querySelector("#fit");
const backgroundInput = document.querySelector("#background");
const interpolationInput = document.querySelector("#interpolation");
const comfyAddressInput = document.querySelector("#comfy-address");
const filenameInput = document.querySelector("#filename");
const previewBtn = document.querySelector("#preview-btn");
const exportBtn = document.querySelector("#export-btn");
const cancelBtn = document.querySelector("#cancel-btn");
const statusEl = document.querySelector("#status");
const logPanel = document.querySelector("#log-panel");
const logOutput = document.querySelector("#log-output");
const logBadge = document.querySelector("#log-badge");
const copyLogBtn = document.querySelector("#copy-log-btn");
const downloadLogBtn = document.querySelector("#download-log-btn");
const clearLogBtn = document.querySelector("#clear-log-btn");
const bar = document.querySelector("#bar");
const barFill = document.querySelector("#bar-fill");
const playAfterRenderInput = document.querySelector("#play-after-render");
const renderedPanel = document.querySelector("#rendered-panel");
const renderedMeta = document.querySelector("#rendered-meta");
const renderedVideo = document.querySelector("#rendered-video");
const renderedSaveBtn = document.querySelector("#rendered-save-btn");
const renderedCloseBtn = document.querySelector("#rendered-close-btn");
const previewCanvas = document.querySelector("#preview-canvas");
const autoAlignInput = document.querySelector("#auto-align");
const matchBrightnessInput = document.querySelector("#match-brightness");
const cleanupStrengthInput = document.querySelector("#cleanup-strength");
const aiMotionGroup = document.querySelector("#ai-motion-group");
const aiMotionPromptInput = document.querySelector("#ai-motion-prompt");
const aiMotionStepsInput = document.querySelector("#ai-motion-steps");
const c3dViewInputs = {
  front: document.querySelector("#c3d-view-front"),
  left: document.querySelector("#c3d-view-left"),
  back: document.querySelector("#c3d-view-back"),
  right: document.querySelector("#c3d-view-right"),
};
const c3dSlots = Object.fromEntries(CHARACTER_3D_VIEWS.map((viewName) => [viewName, {
  root: document.querySelector(`#c3d-slot-${viewName}`),
  uploadBtn: document.querySelector(`.c3d-upload-btn[data-view="${viewName}"]`),
  uploadInput: document.querySelector(`#c3d-upload-${viewName}`),
  preview: document.querySelector(`#c3d-upload-preview-${viewName}`),
  thumb: document.querySelector(`#c3d-upload-thumb-${viewName}`),
  name: document.querySelector(`#c3d-upload-name-${viewName}`),
  clearBtn: document.querySelector(`.c3d-clear-btn[data-view="${viewName}"]`),
  status: document.querySelector(`#c3d-slot-status-${viewName}`),
}]));
// Standalone images uploaded straight into an angle slot (never added to the video clip).
const c3dSlotUploads = { front: null, left: null, back: null, right: null }; // { file, url, name }
const c3dQualityInput = document.querySelector("#c3d-quality");
const c3dRemoveBgInput = document.querySelector("#c3d-remove-bg");
const c3dBuildBtn = document.querySelector("#c3d-build-btn");
const c3dCutoutStep = document.querySelector("#c3d-cutout-step");
const c3dCutoutGrid = document.querySelector("#c3d-cutout-grid");
const c3dCutoutContinueBtn = document.querySelector("#c3d-cutout-continue-btn");
const c3dCutoutOriginalsBtn = document.querySelector("#c3d-cutout-originals-btn");
const c3dCutoutCancelBtn = document.querySelector("#c3d-cutout-cancel-btn");
const viewer3dPanel = document.querySelector("#viewer3d-panel");
const viewer3dMeta = document.querySelector("#viewer3d-meta");
const viewer3dCanvas = document.querySelector("#viewer3d-canvas");
const viewer3dWireBtn = document.querySelector("#viewer3d-wire-btn");
const viewer3dSpinBtn = document.querySelector("#viewer3d-spin-btn");
const viewer3dResetBtn = document.querySelector("#viewer3d-reset-btn");
const viewer3dSaveBtn = document.querySelector("#viewer3d-save-btn");
const viewer3dCloseBtn = document.querySelector("#viewer3d-close-btn");

const items = [];
let selectedId = null;
let previewTimer = null;
let jobId = 0;
let busy = false;
let dragId = null;
let activeProvider = null;

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;

addBtn.addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", () => {
  addFiles(fileInput.files);
  fileInput.value = "";
});

["dragenter", "dragover"].forEach((type) => {
  window.addEventListener(type, (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    stage.classList.add("dragover");
  });
});

window.addEventListener("dragleave", (event) => {
  if (event.target === document.documentElement || event.target === document.body) {
    stage.classList.remove("dragover");
  }
});

window.addEventListener("drop", (event) => {
  stage.classList.remove("dragover");
  if (!isFileDrag(event)) return;
  event.preventDefault();
  addFiles(event.dataTransfer.files);
});

secondsInput.addEventListener("input", () => {
  stopPreview();
  updateSummary();
});
fpsInput.addEventListener("change", updateSummary);
sizeInput.addEventListener("change", () => {
  stopPreview();
  updatePreview();
  updateSummary();
  updateSizeNote();
  const size = outputSize();
  if (size.source === "first-image" || size.source === "fallback") {
    logEvent("info", describeOutputSize(size));
  }
});
fitInput.addEventListener("change", () => {
  stopPreview();
  updatePreview();
});
backgroundInput.addEventListener("input", () => {
  applyStageLook();
  if (cleanupActive(cleanupSettings())) {
    stopPreview();
    updatePreview();
  }
});
previewBtn.addEventListener("click", togglePreview);
exportBtn.addEventListener("click", exportVideo);
cancelBtn.addEventListener("click", cancelExport);

// ---- Play after render + rendered video player -----------------------------

const PLAY_AFTER_RENDER_KEY = "gooderer.playAfterRender";
let renderedUrl = null;
let renderedBlob = null;
let renderedFilename = "gooderer.mp4";

function loadPlayAfterRenderPreference() {
  if (!playAfterRenderInput) return;
  try {
    const stored = localStorage.getItem(PLAY_AFTER_RENDER_KEY);
    if (stored === "0" || stored === "false") playAfterRenderInput.checked = false;
    else if (stored === "1" || stored === "true") playAfterRenderInput.checked = true;
  } catch {
    // localStorage can be unavailable (private mode, blocked storage); keep the default.
  }
}

playAfterRenderInput?.addEventListener("change", () => {
  try {
    localStorage.setItem(PLAY_AFTER_RENDER_KEY, playAfterRenderInput.checked ? "1" : "0");
  } catch {
    // Preference simply won't persist.
  }
});

function revokeRenderedUrl() {
  if (renderedUrl) {
    URL.revokeObjectURL(renderedUrl);
    renderedUrl = null;
  }
}

const META_SEPARATOR = " \u00b7 ";

function formatRenderedMeta({ filename, mode, width, height, size }) {
  const parts = [filename, mode];
  if (width && height) parts.push(`${width}\u00d7${height}`);
  parts.push(formatBytes(size));
  return parts.join(META_SEPARATOR);
}

function showRenderedVideo(blob, info) {
  if (!renderedPanel || !renderedVideo || !blob) return;
  stopPreview();
  renderedVideo.pause();
  revokeRenderedUrl();
  renderedBlob = blob;
  renderedFilename = info.filename;
  renderedUrl = URL.createObjectURL(blob);
  renderedVideo.src = renderedUrl;
  renderedMeta.textContent = formatRenderedMeta({ ...info, size: blob.size });
  renderedPanel.hidden = false;
  renderedVideo.load();

  const autoplay = Boolean(playAfterRenderInput?.checked);
  logEvent("info", `Rendered video loaded into the in-app player: ${renderedMeta.textContent}.`, {
    playAfterRender: autoplay ? "on" : "off",
  });
  if (!autoplay) {
    logEvent("info", "Play after render is off, so the rendered video is paused at the start. Press Play in the player to watch it.");
    return;
  }
  try {
    renderedPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch {
    renderedPanel.scrollIntoView();
  }
  const playPromise = renderedVideo.play();
  if (playPromise && typeof playPromise.then === "function") {
    playPromise
      .then(() => logEvent("info", "Playing the rendered video in the app."))
      .catch((error) => {
        logEvent("info", "Autoplay was blocked by the browser. Press Play in the Rendered video player to watch it.",
          error instanceof Error ? `${error.name}: ${error.message}` : String(error));
      });
  }
}

renderedVideo?.addEventListener("loadedmetadata", () => {
  if (!renderedMeta || !renderedVideo.videoWidth || !renderedVideo.videoHeight) return;
  // Prefer the real encoded dimensions once the browser has read them.
  const parts = renderedMeta.textContent.split(META_SEPARATOR);
  const actual = `${renderedVideo.videoWidth}\u00d7${renderedVideo.videoHeight}`;
  const sizeIndex = parts.findIndex((part) => /^\d+\u00d7\d+$/.test(part));
  if (sizeIndex >= 0) {
    if (parts[sizeIndex] === actual) return;
    parts[sizeIndex] = actual;
  } else {
    parts.splice(Math.max(1, parts.length - 1), 0, actual);
  }
  renderedMeta.textContent = parts.join(META_SEPARATOR);
});

renderedSaveBtn?.addEventListener("click", async () => {
  if (!renderedBlob) return;
  try {
    const { handle, canceled } = await pickDownloadLocation(renderedFilename);
    if (canceled) {
      logEvent("info", "Save copy canceled in the Save dialog.");
      return;
    }
    if (handle) await saveBlobToHandle(renderedBlob, handle);
    else downloadBlob(renderedBlob, renderedFilename);
    logEvent("info", `Saved another copy of ${renderedFilename} (${formatBytes(renderedBlob.size)}).`);
    setStatus(`Saved ${renderedFilename} \u00b7 ${formatBytes(renderedBlob.size)}`);
  } catch (error) {
    logEvent("error", "Could not save a copy of the rendered video.", error instanceof Error ? (error.stack || error.message) : String(error));
    setStatus("Could not save a copy of the rendered video. See the Log below.", true);
  }
});

renderedCloseBtn?.addEventListener("click", () => {
  if (!renderedVideo) return;
  renderedVideo.pause();
  renderedPanel.hidden = true;
  logEvent("info", "Rendered video player closed.");
});

window.addEventListener("beforeunload", () => {
  renderedVideo?.pause();
  revokeRenderedUrl();
});

function isFileDrag(event) {
  return [...(event.dataTransfer?.types || [])].includes("Files");
}

function isImage(file) {
  return file.type.startsWith("image/") || IMAGE_EXT.test(file.name);
}

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle("status-error", Boolean(isError));
}

// ---- Activity & Error Log -------------------------------------------------

const LOG_LIMIT = 500;
const logEntries = [];
let logErrorCount = 0;

function formatLogDetails(details) {
  if (details === undefined || details === null) return "";
  if (typeof details === "string") return details;
  if (details instanceof Error) return details.stack || `${details.name}: ${details.message}`;
  try {
    return JSON.stringify(details, null, 2);
  } catch {
    return String(details);
  }
}

function formatLogEntry(entry) {
  const head = `[${entry.time}] ${entry.level.toUpperCase().padEnd(5)} ${entry.message}`;
  if (!entry.details) return head;
  const indented = entry.details.split("\n").map((line) => `    ${line}`).join("\n");
  return `${head}\n${indented}`;
}

function renderLog() {
  logOutput.replaceChildren();
  if (!logEntries.length) {
    const empty = document.createElement("div");
    empty.className = "log-empty";
    empty.textContent = "No log entries yet.";
    logOutput.append(empty);
  }
  for (const entry of logEntries) {
    const line = document.createElement("div");
    line.className = `log-line log-${entry.level}`;
    line.textContent = formatLogEntry(entry);
    logOutput.append(line);
  }
  logOutput.scrollTop = logOutput.scrollHeight;
  const warningCount = logEntries.filter((entry) => entry.level === "warn").length;
  const badgeParts = [];
  if (logErrorCount > 0) badgeParts.push(`${logErrorCount} error${logErrorCount === 1 ? "" : "s"}`);
  if (warningCount > 0) badgeParts.push(`${warningCount} warning${warningCount === 1 ? "" : "s"}`);
  logBadge.hidden = badgeParts.length === 0;
  logBadge.textContent = badgeParts.join(" · ");
  logBadge.classList.toggle("log-badge-warn", logErrorCount === 0 && warningCount > 0);
  logPanel.classList.toggle("has-error", logErrorCount > 0);
  logPanel.classList.toggle("has-warning", logErrorCount === 0 && warningCount > 0);
}

function logEvent(level, message, details) {
  const normalized = level === "warn" || level === "error" ? level : "info";
  const now = new Date();
  const time = `${now.toLocaleTimeString([], { hour12: false })}.${(String(now.getMilliseconds())).padStart(3, "0")}`;
  logEntries.push({
    time: `${now.toLocaleDateString()} ${time}`,
    level: normalized,
    message: String(message),
    details: formatLogDetails(details),
  });
  if (normalized === "error") logErrorCount += 1;
  while (logEntries.length > LOG_LIMIT) {
    const removed = logEntries.shift();
    if (removed.level === "error") logErrorCount -= 1;
  }
  const writer = normalized === "error" ? console.error : normalized === "warn" ? console.warn : console.log;
  writer.call(console, `[Gooderer] ${message}`, details ?? "");
  renderLog();
}

function getLogText() {
  return logEntries.length ? logEntries.map(formatLogEntry).join("\n") : "No log entries.";
}

function revealLog() {
  if (logPanel && "open" in logPanel) logPanel.open = true;
  logPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
  logOutput.scrollTop = logOutput.scrollHeight;
}

async function copyLog() {
  const text = getLogText();
  try {
    if (!navigator.clipboard?.writeText) throw new Error("Clipboard API unavailable");
    await navigator.clipboard.writeText(text);
    setStatus("Log copied to the clipboard.");
    return;
  } catch {
    // Fall back to a temporary textarea for older or restricted browsers.
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  }
  area.remove();
  setStatus(copied ? "Log copied to the clipboard." : "Could not copy the log. Select the log text and copy it manually.", !copied);
}

copyLogBtn.addEventListener("click", copyLog);
downloadLogBtn.addEventListener("click", () => {
  downloadBlob(new Blob([getLogText()], { type: "text/plain" }), "gooderer-log.txt");
});
clearLogBtn.addEventListener("click", () => {
  logEntries.length = 0;
  logErrorCount = 0;
  renderLog();
});

window.addEventListener("error", (event) => {
  logEvent("error", `Unhandled error: ${event.message || "unknown error"}`, {
    source: event.filename,
    line: event.lineno,
    column: event.colno,
    stack: event.error?.stack,
  });
});

window.addEventListener("unhandledrejection", (event) => {
  const reason = event.reason;
  logEvent("error", `Unhandled promise rejection: ${reason instanceof Error ? reason.message : String(reason)}`, reason);
});

renderLog();
logEvent("info", "Gooderer loaded.", {
  userAgent: navigator.userAgent,
  saveFilePicker: typeof window.showSaveFilePicker === "function",
  videoEncoder: "VideoEncoder" in window,
});

function clampSeconds() {
  const value = Number(secondsInput.value);
  if (!Number.isFinite(value)) return 2;
  return Math.min(60, Math.max(0.1, value));
}

async function addFiles(fileList) {
  stopPreview();
  const incoming = [...fileList].filter(isImage);
  if (!incoming.length) {
    setStatus("Choose PNG, JPEG, WebP, GIF, or BMP images.");
    return;
  }

  const skipped = [];
  setStatus("Reading images…");
  for (const file of incoming) {
    const url = URL.createObjectURL(file);
    try {
      const bitmap = await createImageBitmap(file);
      const item = {
        id: crypto.randomUUID(),
        file,
        url,
        name: file.name,
        width: bitmap.width,
        height: bitmap.height,
      };
      bitmap.close();
      items.push(item);
      if (!selectedId) selectedId = item.id;
      renderStrip();
      updatePreview();
      updateSummary();
    } catch {
      URL.revokeObjectURL(url);
      skipped.push(file.name);
    }
  }

  if (skipped.length) {
    setStatus(`Skipped ${skipped.length} file${skipped.length === 1 ? "" : "s"} that the browser could not read.`);
  } else {
    setStatus("");
  }
  updateButtons();
}

function renderStrip() {
  strip.replaceChildren();
  items.forEach((item, index) => {
    const li = document.createElement("li");
    li.className = "frame";
    li.draggable = true;
    if (item.id === selectedId) li.classList.add("selected");
    li.dataset.id = item.id;

    const badge = document.createElement("span");
    badge.className = "index-badge";
    badge.textContent = String(index + 1).padStart(2, "0");

    const img = document.createElement("img");
    img.className = "thumb";
    img.src = item.url;
    img.alt = "";

    const meta = document.createElement("div");
    meta.className = "frame-meta";
    const name = document.createElement("p");
    name.className = "frame-name";
    name.textContent = item.name;
    name.title = item.name;

    const tools = document.createElement("div");
    tools.className = "frame-tools";
    tools.append(
      iconButton("←", "Move earlier", () => moveItem(item.id, -1)),
      iconButton("→", "Move later", () => moveItem(item.id, 1)),
      iconButton("×", "Remove", () => removeItem(item.id), "danger"),
    );
    meta.append(name, tools);
    li.append(badge, img, meta);

    li.addEventListener("click", (event) => {
      if (event.target.closest("button")) return;
      stopPreview();
      selectedId = item.id;
      renderStrip();
      updatePreview();
    });

    li.addEventListener("dragstart", (event) => {
      dragId = item.id;
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", item.id);
    });
    li.addEventListener("dragover", (event) => {
      if (!dragId) return;
      event.preventDefault();
      const before = event.clientX < li.getBoundingClientRect().left + li.getBoundingClientRect().width / 2;
      li.classList.toggle("insert-before", before);
      li.classList.toggle("insert-after", !before);
    });
    li.addEventListener("dragleave", () => {
      li.classList.remove("insert-before", "insert-after");
    });
    li.addEventListener("drop", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const before = event.clientX < li.getBoundingClientRect().left + li.getBoundingClientRect().width / 2;
      reorder(dragId, item.id, before);
      dragId = null;
    });
    li.addEventListener("dragend", () => {
      dragId = null;
      li.classList.remove("insert-before", "insert-after");
    });

    strip.append(li);
  });
  syncCharacter3dViewSelects();
}

function iconButton(label, title, onClick, extraClass) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = extraClass ? `icon-btn ${extraClass}` : "icon-btn";
  button.textContent = label;
  button.title = title;
  button.setAttribute("aria-label", title);
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    onClick();
  });
  return button;
}

function moveItem(id, direction) {
  stopPreview();
  const index = items.findIndex((item) => item.id === id);
  const next = index + direction;
  if (index < 0 || next < 0 || next >= items.length) return;
  const [item] = items.splice(index, 1);
  items.splice(next, 0, item);
  renderStrip();
  updateSummary();
}

function removeItem(id) {
  stopPreview();
  const index = items.findIndex((item) => item.id === id);
  if (index < 0) return;
  const [item] = items.splice(index, 1);
  URL.revokeObjectURL(item.url);
  if (selectedId === id) selectedId = items[index]?.id || items[index - 1]?.id || null;
  renderStrip();
  updatePreview();
  updateSummary();
  updateButtons();
}

function reorder(fromId, toId, before) {
  stopPreview();
  const from = items.findIndex((item) => item.id === fromId);
  if (from < 0 || fromId === toId) {
    renderStrip();
    return;
  }
  const [item] = items.splice(from, 1);
  let to = items.findIndex((entry) => entry.id === toId);
  if (!before) to += 1;
  items.splice(to, 0, item);
  selectedId = item.id;
  renderStrip();
  updatePreview();
}

function selectedItem() {
  return items.find((item) => item.id === selectedId) || null;
}

const MIN_FRAME_SIDE = 64;
const SOURCE_FALLBACK_SIZE = { width: 1280, height: 720 };

// H.264 with yuv420p needs even dimensions; very small frames are also rejected
// by some encoders, so keep each side at least 64 pixels.
function evenSide(value) {
  const rounded = Math.round(Number(value) || 0);
  const bounded = Math.max(MIN_FRAME_SIDE, rounded);
  return bounded % 2 === 0 ? bounded : bounded + 1;
}

function outputSize() {
  const choice = sizeInput.value;
  if (choice !== "source") {
    const [width, height] = choice.split("x").map(Number);
    return { width: evenSide(width), height: evenSide(height), source: "preset" };
  }
  const first = items[0];
  if (!first || !first.width || !first.height) {
    return { ...SOURCE_FALLBACK_SIZE, source: "fallback" };
  }
  return {
    width: evenSide(first.width),
    height: evenSide(first.height),
    source: "first-image",
    originalWidth: first.width,
    originalHeight: first.height,
    firstName: first.name,
  };
}

function describeOutputSize(size = outputSize()) {
  if (size.source === "fallback") {
    return `Match first image: no image loaded yet, previewing ${size.width}×${size.height}.`;
  }
  if (size.source === "first-image") {
    const rounded = size.width !== size.originalWidth || size.height !== size.originalHeight;
    return `Match first image (${size.firstName}): ${size.originalWidth}×${size.originalHeight}` +
      (rounded ? ` → ${size.width}×${size.height} (rounded to even values for H.264).` : ".");
  }
  return "";
}

function updateSizeNote() {
  if (!sizeNote) return;
  sizeNote.textContent = describeOutputSize();
}

function applyStageLook() {
  const { width, height } = outputSize();
  stage.style.setProperty("--stage-ratio", String(width / height));
  stage.style.aspectRatio = `${width} / ${height}`;
  stage.style.background = backgroundInput.value;
  preview.style.objectFit = fitInput.value === "cover" ? "cover" : "contain";
}

let previewRun = 0;

function showRawPreview(item) {
  if (previewCanvas) previewCanvas.hidden = true;
  preview.hidden = false;
  preview.src = item.url;
  preview.alt = item.name;
}

function updatePreview() {
  const item = selectedItem();
  applyStageLook();
  previewRun += 1;
  if (!item) {
    preview.hidden = true;
    preview.removeAttribute("src");
    if (previewCanvas) previewCanvas.hidden = true;
    stageEmpty.hidden = false;
    return;
  }
  stageEmpty.hidden = true;
  if (cleanupActive(cleanupSettings()) && previewCanvas) {
    showCleanedStill(item, previewRun);
    return;
  }
  showRawPreview(item);
}

// Show the selected frame after the enabled cleanup steps (uses the shared cache).
async function showCleanedStill(item, run) {
  try {
    const { width, height } = outputSize();
    const processed = await getCleanedFrames(width, height, cleanupSettings());
    if (run !== previewRun || previewTimer) return;
    const index = items.findIndex((entry) => entry.id === item.id);
    const canvas = processed?.canvases[index];
    if (!canvas) {
      showRawPreview(item);
      return;
    }
    drawCanvasToPreview(canvas);
  } catch (error) {
    logEvent("warn", "Could not show the cleaned preview; showing the original image.", error instanceof Error ? error.message : String(error));
    if (run === previewRun) showRawPreview(item);
  }
}

function drawCanvasToPreview(canvas) {
  if (!previewCanvas) return;
  if (previewCanvas.width !== canvas.width || previewCanvas.height !== canvas.height) {
    previewCanvas.width = canvas.width;
    previewCanvas.height = canvas.height;
  }
  const ctx = previewCanvas.getContext("2d");
  ctx.drawImage(canvas, 0, 0);
  preview.hidden = true;
  previewCanvas.hidden = false;
}

function updateSummary() {
  updateSizeNote();
  if (!items.length) {
    summary.textContent = "Add images to begin.";
    return;
  }
  const seconds = clampSeconds();
  const total = items.length * seconds;
  const { width, height } = outputSize();
  summary.textContent = `${items.length} image${items.length === 1 ? "" : "s"} · ${formatSeconds(total)} · ${width}×${height}`;
}

function formatSeconds(total) {
  if (total < 60) return `${trimNumber(total)} sec`;
  const minutes = Math.floor(total / 60);
  const seconds = Math.round(total % 60);
  return `${minutes} min ${seconds} sec`;
}

function trimNumber(value) {
  return Number(value.toFixed(1)).toString();
}

function updateButtons() {
  const empty = items.length === 0;
  previewBtn.disabled = empty || busy;
  exportBtn.disabled = empty || busy;
  addBtn.disabled = busy;
  previewBtn.textContent = previewTimer ? "Stop" : "Preview";
  if (typeof updateCharacter3dSlots === "function") updateCharacter3dSlots();
  if (c3dBuildBtn) c3dBuildBtn.disabled = busy || !hasAnyCharacter3dView();
}

function stopPreview() {
  previewRun += 1;
  if (previewTimer) {
    clearTimeout(previewTimer);
    previewTimer = null;
    updateButtons();
  }
}

async function togglePreview() {
  if (previewTimer) {
    stopPreview();
    updatePreview();
    return;
  }
  if (!items.length) return;
  let index = Math.max(0, items.findIndex((item) => item.id === selectedId));
  const settings = cleanupSettings();
  let cleaned = null;
  if (cleanupActive(settings)) {
    previewRun += 1;
    const run = previewRun;
    previewBtn.disabled = true;
    try {
      const { width, height } = outputSize();
      cleaned = await getCleanedFrames(width, height, settings);
    } catch (error) {
      logEvent("warn", "Could not prepare cleaned frames for Preview; previewing the original images.", error instanceof Error ? error.message : String(error));
    }
    previewBtn.disabled = false;
    if (run !== previewRun || !items.length) return;
  }
  const show = () => {
    if (!items.length) {
      stopPreview();
      return;
    }
    index %= items.length;
    selectedId = items[index].id;
    markSelected();
    if (cleaned?.canvases[index]) {
      applyStageLook();
      drawCanvasToPreview(cleaned.canvases[index]);
    } else {
      updatePreviewKeepingTimer();
    }
    index = (index + 1) % items.length;
    previewTimer = setTimeout(show, clampSeconds() * 1000);
    updateButtons();
  };
  show();
}

// Like updatePreview, but without cancelling the running preview loop.
function updatePreviewKeepingTimer() {
  const item = selectedItem();
  applyStageLook();
  if (item) showRawPreview(item);
}

function markSelected() {
  strip.querySelectorAll(".frame").forEach((frame) => {
    frame.classList.toggle("selected", frame.dataset.id === selectedId);
  });
  strip.querySelector(".frame.selected")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function setProgress(done, total) {
  const pct = total === 0 ? 0 : Math.round((done / total) * 100);
  bar.hidden = false;
  barFill.style.width = `${pct}%`;
  cancelBtn.hidden = false;
}

function clearProgress() {
  bar.hidden = true;
  barFill.style.width = "0%";
  cancelBtn.hidden = true;
}

function cancelExport() {
  logEvent("info", "Export canceled by the user.");
  jobId += 1;
  if (activeProvider) {
    activeProvider.interrupt();
    activeProvider = null;
  }
  busy = false;
  clearProgress();
  updateButtons();
  setStatus("Export cancelled.");
}

// ---- Frame cleanup (auto-align, match brightness, denoise & sharpen) --------

const AUTO_ALIGN_KEY = "gooderer.autoAlign";
const MATCH_BRIGHTNESS_KEY = "gooderer.matchBrightness";
const CLEANUP_STRENGTH_KEY = "gooderer.cleanupStrength";

function readStored(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Preference simply won't persist.
  }
}

function loadCleanupPreferences() {
  if (autoAlignInput) autoAlignInput.checked = readStored(AUTO_ALIGN_KEY) === "1";
  if (matchBrightnessInput) matchBrightnessInput.checked = readStored(MATCH_BRIGHTNESS_KEY) === "1";
  if (cleanupStrengthInput) cleanupStrengthInput.value = normalizeCleanupStrength(readStored(CLEANUP_STRENGTH_KEY));
}

function cleanupSettings() {
  return {
    autoAlign: Boolean(autoAlignInput?.checked),
    matchBrightness: Boolean(matchBrightnessInput?.checked),
    cleanupStrength: normalizeCleanupStrength(cleanupStrengthInput?.value),
  };
}

function describeCleanupSettings(settings) {
  const parts = [];
  if (settings.autoAlign) parts.push("auto-align");
  if (settings.matchBrightness) parts.push("match brightness");
  if (settings.cleanupStrength !== "off") parts.push("denoise & sharpen " + settings.cleanupStrength);
  return parts.length ? parts.join(", ") : "off";
}

function onCleanupChange() {
  writeStored(AUTO_ALIGN_KEY, autoAlignInput?.checked ? "1" : "0");
  writeStored(MATCH_BRIGHTNESS_KEY, matchBrightnessInput?.checked ? "1" : "0");
  writeStored(CLEANUP_STRENGTH_KEY, normalizeCleanupStrength(cleanupStrengthInput?.value));
  stopPreview();
  updatePreview();
}

autoAlignInput?.addEventListener("change", onCleanupChange);
matchBrightnessInput?.addEventListener("change", onCleanupChange);
cleanupStrengthInput?.addEventListener("change", onCleanupChange);

// Cache of cleaned frame canvases, keyed by image order/ids, output size, fit,
// background and cleanup settings, shared by Preview and every export mode.
const CLEANED_CACHE_LIMIT = 3;
const cleanedCache = new Map();

function cleanedCacheKey(width, height, settings) {
  return JSON.stringify([
    items.map((item) => item.id),
    width,
    height,
    fitInput.value,
    backgroundInput.value,
    settings.autoAlign,
    settings.matchBrightness,
    settings.cleanupStrength,
  ]);
}

async function renderBaseFrame(item, width, height) {
  const bitmap = await createImageBitmap(item.file);
  const { canvas, ctx } = makeCanvas(width, height);
  drawStill(ctx, bitmap, width, height);
  bitmap.close();
  return { canvas, ctx };
}

function imageDataToCanvas(image) {
  const { canvas, ctx } = makeCanvas(image.width, image.height);
  const data = image.data instanceof Uint8ClampedArray ? image.data : new Uint8ClampedArray(image.data);
  ctx.putImageData(new ImageData(data, image.width, image.height), 0, 0);
  return canvas;
}

async function getCleanedFrames(width, height, settings) {
  if (!cleanupActive(settings) || !items.length) return null;
  const key = cleanedCacheKey(width, height, settings);
  if (cleanedCache.has(key)) {
    const hit = cleanedCache.get(key);
    cleanedCache.delete(key);
    cleanedCache.set(key, hit);
    return { ...hit, cached: true };
  }
  const started = performance.now();
  const snapshot = items.slice();
  const base = [];
  for (const item of snapshot) {
    const { canvas, ctx } = await renderBaseFrame(item, width, height);
    base.push(ctx.getImageData(0, 0, width, height));
    // Yield so the page stays responsive while preparing many frames.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  const { frames, report } = processFrameSequence(base, {
    ...settings,
    fit: fitInput.value,
    background: backgroundInput.value,
  });
  const canvases = frames.map((frame) => imageDataToCanvas(frame));
  const entry = { canvases, report, key, ms: Math.round(performance.now() - started) };
  cleanedCache.set(key, entry);
  while (cleanedCache.size > CLEANED_CACHE_LIMIT) {
    const oldest = cleanedCache.keys().next().value;
    cleanedCache.delete(oldest);
  }
  return { ...entry, cached: false };
}

function canvasToBlob(canvas) {
  if (typeof canvas.convertToBlob === "function") return canvas.convertToBlob({ type: "image/png" });
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Could not encode a cleaned frame."))), "image/png");
  });
}

// Prepare cleaned PNG files for ComfyUI (RIFE/FILM) uploads, or null if cleanup is off.
async function cleanedFilesForComfy(width, height, settings) {
  const cleaned = await getCleanedFrames(width, height, settings);
  if (!cleaned) return null;
  const files = [];
  for (let index = 0; index < cleaned.canvases.length; index += 1) {
    const blob = await canvasToBlob(cleaned.canvases[index]);
    files.push(new File([blob], "gooderer-clean-" + (index + 1) + ".png", { type: "image/png" }));
  }
  return { files, cleaned };
}

function logCleanupSummary(cleaned, settings, context) {
  if (!cleanupActive(settings) || !cleaned) return;
  const summary = describeCleanupReport(cleaned.report);
  logEvent("info", "Frame cleanup (" + context + "): " + describeCleanupSettings(settings) + "." + (summary ? " " + summary + "." : ""), {
    cached: cleaned.cached,
    processingMs: cleaned.ms,
  });
}

function bitrateFor(width, height, fps) {
  const reference = 5_000_000 / (1920 * 1080);
  return Math.round(Math.max(700_000, width * height * reference * (fps / 30)));
}

// Minimum H.264 level for a frame size, based on macroblocks per frame and per
// second (Annex A limits). Vertical 1080×1920 has the same pixel count as
// 1920×1080, and "Match first image" can be larger than 1080p.
const AVC_LEVELS = [
  { idc: 0x1f, maxFrameMacroblocks: 3600, maxMacroblocksPerSecond: 108000 },
  { idc: 0x20, maxFrameMacroblocks: 5120, maxMacroblocksPerSecond: 216000 },
  { idc: 0x28, maxFrameMacroblocks: 8192, maxMacroblocksPerSecond: 245760 },
  { idc: 0x2a, maxFrameMacroblocks: 8704, maxMacroblocksPerSecond: 522240 },
  { idc: 0x32, maxFrameMacroblocks: 22080, maxMacroblocksPerSecond: 589824 },
  { idc: 0x33, maxFrameMacroblocks: 36864, maxMacroblocksPerSecond: 983040 },
  { idc: 0x34, maxFrameMacroblocks: 36864, maxMacroblocksPerSecond: 2073600 },
  { idc: 0x3c, maxFrameMacroblocks: 139264, maxMacroblocksPerSecond: 4177920 },
];

function codecCandidates(width, height, fps = 30) {
  const frameMacroblocks = Math.ceil(width / 16) * Math.ceil(height / 16);
  const perSecond = frameMacroblocks * fps;
  const startIndex = Math.max(0, AVC_LEVELS.findIndex((level) =>
    frameMacroblocks <= level.maxFrameMacroblocks && perSecond <= level.maxMacroblocksPerSecond));
  const levels = AVC_LEVELS.slice(startIndex).map((level) => level.idc.toString(16).padStart(2, "0"));
  const candidates = [];
  for (const level of levels) {
    candidates.push(`avc1.6400${level}`, `avc1.4d00${level}`, `avc1.4200${level}`);
  }
  candidates.push("avc1.640028", "avc1.4d001f", "avc1.42001f");
  return [...new Set(candidates)];
}

async function resolveConfig(width, height, fps) {
  if (!("VideoEncoder" in window)) {
    throw new Error("This browser cannot encode video. Open Gooderer in Microsoft Edge or Chrome.");
  }
  const bitrate = bitrateFor(width, height, fps);
  for (const codec of codecCandidates(width, height, fps)) {
    for (const hardwareAcceleration of ["prefer-hardware", "prefer-software"]) {
      const config = {
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
        hardwareAcceleration,
        latencyMode: "quality",
        avc: { format: "avc" },
      };
      try {
        const result = await VideoEncoder.isConfigSupported(config);
        if (result.supported) return config;
      } catch {
        // Try the next encoder option.
      }
    }
  }
  throw new Error("Could not find a supported H.264 encoder for this frame size.");
}

function makeCanvas(width, height) {
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d", { alpha: false }) || canvas.getContext("2d");
    if (ctx) return { canvas, ctx };
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return { canvas, ctx: canvas.getContext("2d", { alpha: false }) || canvas.getContext("2d") };
}

function drawStill(ctx, bitmap, width, height) {
  ctx.fillStyle = backgroundInput.value;
  ctx.fillRect(0, 0, width, height);
  const scale = fitInput.value === "cover"
    ? Math.max(width / bitmap.width, height / bitmap.height)
    : Math.min(width / bitmap.width, height / bitmap.height);
  const dw = bitmap.width * scale;
  const dh = bitmap.height * scale;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, (width - dw) / 2, (height - dh) / 2, dw, dh);
}

async function waitForCapacity(encoder, currentJob) {
  while (encoder.encodeQueueSize > 4) {
    if (currentJob !== jobId) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function formatBytes(bytes) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function exportVideo() {
  if (!items.length || busy) return;
  // Use the File name field directly. A window.prompt here would consume the
  // click's user activation, and browsers then refuse to open showSaveFilePicker().
  const filename = normalizeFilename(filenameInput.value);
  let pickerResult;
  try {
    pickerResult = await pickDownloadLocation(filename);
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "Could not open the save dialog.");
    return;
  }
  if (pickerResult.canceled) {
    setStatus("Export canceled.");
    logEvent("info", "Export canceled in the Save dialog.");
    return;
  }

  stopPreview();
  const seconds = clampSeconds();
  secondsInput.value = String(seconds);
  const fps = Number(fpsInput.value);
  const framesPerImage = Math.max(1, Math.round(seconds * fps));
  const { width, height } = outputSize();
  const interpolationMode = interpolationInput.value;
  const cleanup = cleanupSettings();
  const currentJob = ++jobId;
  busy = true;
  updateButtons();
  setProgress(0, interpolationMode === "browser" ? items.length * framesPerImage : 1);
  setStatus(interpolationMode === "browser" ? "Preparing encoder…" : "Preparing ComfyUI workflow…");
  const modeLabel = interpolationMode === "browser"
    ? "Browser (no interpolation)"
    : interpolationMode === "ltxv"
      ? "ComfyUI + LTX-Video (AI motion)"
      : `ComfyUI + ${interpolationMode === "rife" ? "RIFE" : "FILM"}`;
  logEvent("info", `Export started: ${modeLabel}.`, {
    file: filename,
    images: items.length,
    secondsEach: seconds,
    fps,
    framesPerImage,
    width,
    height,
    frameSize: describeOutputSize() || sizeInput.options[sizeInput.selectedIndex]?.textContent || sizeInput.value,
    fit: fitInput.value,
    frameCleanup: describeCleanupSettings(cleanup),
    saveDialog: pickerResult.handle ? "file chosen (file created now, written after export)" : "browser download",
    comfyAddress: interpolationMode === "browser" ? undefined : comfyAddressInput.value,
  });

  let encoder = null;
  let saved = false;
  try {
    if (interpolationMode === "ltxv") {
      const aiOpts = aiMotionSettings();
      const { width: genWidth, height: genHeight } = computeLtxvDimensions(width, height);
      const framesPerPair = computeLtxvFrameCount(seconds, fps);
      const config = await resolveConfig(genWidth, genHeight, fps);
      if (currentJob !== jobId) return;

      const provider = new LocalInterpolationProvider({
        address: comfyAddressInput.value,
        engine: "LTX-Video",
        onLog: logEvent,
      });
      activeProvider = provider;
      let comfyFiles = items.map((item) => item.file);
      if (cleanupActive(cleanup)) {
        setStatus("Cleaning up frames…");
        const prepared = await cleanedFilesForComfy(width, height, cleanup);
        if (currentJob !== jobId) return;
        if (prepared) {
          comfyFiles = prepared.files;
          logCleanupSummary(prepared.cleaned, cleanup, "ComfyUI + LTX-Video");
        }
      }

      const generated = await provider.generateAiMotionFrames(
        comfyFiles,
        {
          seconds,
          frameRate: fps,
          width,
          height,
          fit: fitInput.value,
          background: backgroundInput.value,
          prompt: aiOpts.prompt,
          steps: aiOpts.steps,
          isCanceled: () => currentJob !== jobId,
          onProgress: (fraction) => setProgress(fraction * 0.9, 1),
        },
        (message) => setStatus(message),
      );
      activeProvider = null;
      if (currentJob !== jobId) {
        logEvent("warn", "Export was canceled; the AI motion video was not saved.");
        return;
      }

      setStatus(`Encoding ${generated.frames.length} AI motion frames into MP4…`);
      const muxer = new Muxer({
        target: new ArrayBufferTarget(),
        video: { codec: "avc", width: generated.width, height: generated.height },
        fastStart: "in-memory",
        firstTimestampBehavior: "offset",
      });
      let encodeError = null;
      encoder = new VideoEncoder({
        output: (chunk, meta) => {
          if (currentJob !== jobId) return;
          muxer.addVideoChunk(chunk, meta);
        },
        error: (error) => {
          if (currentJob === jobId) encodeError = error;
        },
      });
      encoder.configure(config);

      const { canvas, ctx } = makeCanvas(generated.width, generated.height);
      const frameDuration = Math.round(1_000_000 / fps);
      for (let i = 0; i < generated.frames.length; i += 1) {
        if (currentJob !== jobId) return;
        const bitmap = await createImageBitmap(generated.frames[i]);
        if (currentJob !== jobId) {
          bitmap.close();
          return;
        }
        ctx.drawImage(bitmap, 0, 0, generated.width, generated.height);
        bitmap.close();
        const frame = new VideoFrame(canvas, { timestamp: i * frameDuration, duration: frameDuration });
        encoder.encode(frame, { keyFrame: i % (fps * 2) === 0 });
        frame.close();
        if (i % 5 === 0 || i === generated.frames.length - 1) {
          setProgress(0.9 + ((i + 1) / generated.frames.length) * 0.1, 1);
        }
        await waitForCapacity(encoder, currentJob);
        if (encodeError) throw encodeError;
      }
      await encoder.flush();
      if (currentJob !== jobId) return;
      if (encodeError) throw encodeError;
      muxer.finalize();

      const blob = new Blob([muxer.target.buffer], { type: "video/mp4" });
      if (pickerResult.handle) {
        await saveBlobToHandle(blob, pickerResult.handle);
      } else {
        downloadBlob(blob, filename);
      }
      setProgress(1, 1);
      setStatus(`Saved ${filename} · ${formatBytes(blob.size)}`);
      saved = true;
      logEvent("info", `Export finished: saved ${filename} (${formatBytes(blob.size)}, ${blob.size} bytes).`, {
        generationSize: `${generated.width}x${generated.height}`,
        framesPerPair,
        totalFrames: generated.frames.length,
        steps: aiOpts.steps,
      });
      showRenderedVideo(blob, {
        filename,
        mode: "ComfyUI + LTX-Video",
        width: generated.width,
        height: generated.height,
      });
      return;
    }

    if (interpolationMode !== "browser") {
      const engine = interpolationMode === "rife" ? "RIFE" : "FILM";
      const provider = new LocalInterpolationProvider({
        address: comfyAddressInput.value,
        engine,
        onLog: logEvent,
      });
      activeProvider = provider;
      let comfyFiles = items.map((item) => item.file);
      if (cleanupActive(cleanup)) {
        setStatus("Cleaning up frames…");
        const prepared = await cleanedFilesForComfy(width, height, cleanup);
        if (currentJob !== jobId) return;
        if (prepared) {
          comfyFiles = prepared.files;
          logCleanupSummary(prepared.cleaned, cleanup, "ComfyUI + " + engine);
        }
      }
      const video = await provider.interpolateSequence(
        comfyFiles,
        {
          framesPerTransition: Math.max(
            interpolationMode === "film" ? 2 : 1,
            Math.round(seconds * fps),
          ),
          frameRate: fps,
          width,
          height,
          fit: fitInput.value,
          background: backgroundInput.value,
          onProgress: (fraction) => setProgress(fraction, 1),
        },
        (message) => setStatus(message),
      );
      if (currentJob !== jobId) {
        logEvent("warn", "Export was canceled; the ComfyUI video was not saved.");
        return;
      }
      if (pickerResult.handle) {
        await saveBlobToHandle(video, pickerResult.handle);
      } else {
        downloadBlob(video, filename);
      }
      setProgress(1, 1);
      setStatus(`Saved ${filename} · ${formatBytes(video.size)}`);
      saved = true;
      logEvent("info", `Export finished: saved ${filename} (${formatBytes(video.size)}, ${video.size} bytes).`);
      showRenderedVideo(video, { filename, mode: `ComfyUI + ${engine}`, width, height });
      return;
    }

    const config = await resolveConfig(width, height, fps);
    if (currentJob !== jobId) return;

    const muxer = new Muxer({
      target: new ArrayBufferTarget(),
      video: { codec: "avc", width, height },
      fastStart: "in-memory",
      firstTimestampBehavior: "offset",
    });

    let encodeError = null;
    encoder = new VideoEncoder({
      output: (chunk, meta) => {
        if (currentJob !== jobId) return;
        muxer.addVideoChunk(chunk, meta);
      },
      error: (error) => {
        if (currentJob === jobId) encodeError = error;
      },
    });
    encoder.configure(config);

    const { canvas, ctx } = makeCanvas(width, height);
    let cleanedFrames = null;
    if (cleanupActive(cleanup)) {
      setStatus("Cleaning up frames…");
      cleanedFrames = await getCleanedFrames(width, height, cleanup);
      if (currentJob !== jobId) return;
      logCleanupSummary(cleanedFrames, cleanup, "Browser");
    }
    const frameDuration = Math.round(1_000_000 / fps);
    let frameIndex = 0;
    const totalFrames = items.length * framesPerImage;

    for (let imageIndex = 0; imageIndex < items.length; imageIndex += 1) {
      if (currentJob !== jobId) return;
      const item = items[imageIndex];
      setStatus(`Encoding ${imageIndex + 1} of ${items.length}…`);
      if (cleanedFrames?.canvases[imageIndex]) {
        ctx.drawImage(cleanedFrames.canvases[imageIndex], 0, 0);
      } else {
        const bitmap = await createImageBitmap(item.file);
        if (currentJob !== jobId) {
          bitmap.close();
          return;
        }
        drawStill(ctx, bitmap, width, height);
        bitmap.close();
      }

      for (let copy = 0; copy < framesPerImage; copy += 1) {
        if (currentJob !== jobId) return;
        const timestamp = frameIndex * frameDuration;
        const frame = new VideoFrame(canvas, { timestamp, duration: frameDuration });
        encoder.encode(frame, { keyFrame: frameIndex % (fps * 2) === 0 });
        frame.close();
        frameIndex += 1;
        if (frameIndex % 5 === 0 || frameIndex === totalFrames) setProgress(frameIndex, totalFrames);
        await waitForCapacity(encoder, currentJob);
        if (encodeError) throw encodeError;
      }
    }

    await encoder.flush();
    if (currentJob !== jobId) return;
    if (encodeError) throw encodeError;
    muxer.finalize();
    const blob = new Blob([muxer.target.buffer], { type: "video/mp4" });
    if (pickerResult.handle) {
      await saveBlobToHandle(blob, pickerResult.handle);
    } else {
      downloadBlob(blob, filename);
    }
    setStatus(`Saved ${filename} · ${formatBytes(blob.size)}`);
    saved = true;
    logEvent("info", `Export finished: saved ${filename} (${formatBytes(blob.size)}, ${blob.size} bytes).`);
    showRenderedVideo(blob, { filename, mode: "Browser", width, height });
  } catch (error) {
    if (currentJob === jobId) {
      const message = error instanceof Error ? error.message : String(error || "Export failed.");
      logEvent("error", "Export failed.", error instanceof Error ? (error.stack || message) : message);
      if (pickerResult.handle) {
        logEvent("warn", `The file chosen in the Save dialog (${filename}) was left empty or unchanged because the export failed. Delete it or export again to overwrite it.`);
      }
      const summary = message.split("\n")[0];
      setStatus(`Export failed: ${summary} See the Log below for details.`, true);
      revealLog();
    } else {
      logEvent("warn", "Export stopped after it was canceled.", error instanceof Error ? error.message : String(error));
    }
  } finally {
    try {
      if (encoder && encoder.state !== "closed") encoder.close();
    } catch {
      // The encoder can already be closed after cancel.
    }
    if (!saved && currentJob !== jobId && pickerResult.handle) {
      logEvent("warn", `Export was canceled. The file chosen in the Save dialog (${filename}) was left empty or unchanged. Delete it or export again to overwrite it.`);
    }
    if (currentJob === jobId) {
      activeProvider = null;
      busy = false;
      clearProgress();
      updateButtons();
    }
  }
}

function normalizeFilename(value) {
  let name = String(value || "")
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "-")
    .replace(/[. ]+$/g, "")
    .replace(/\.mp4$/i, "");
  name = name.trim();
  return `${name || "gooderer"}.mp4`;
}

async function pickDownloadLocation(filename) {
  if (typeof window.showSaveFilePicker !== "function") {
    return { handle: null, canceled: false };
  }

  try {
    const handle = await window.showSaveFilePicker({
      suggestedName: filename,
      types: [{
        description: "MP4 video",
        accept: { "video/mp4": [".mp4"] },
      }],
    });
    return { handle, canceled: false };
  } catch (error) {
    if (error && error.name === "AbortError") {
      return { handle: null, canceled: true };
    }
    // SecurityError, unsupported context, etc.: fall back to a normal download.
    logEvent("warn", "Save dialog unavailable; falling back to a browser download.", error);
    return { handle: null, canceled: false };
  }
}

async function saveBlobToHandle(blob, handle) {
  const writable = await handle.createWritable();
  try {
    await writable.write(blob);
    await writable.close();
  } catch (error) {
    try {
      await writable.abort();
    } catch {
      // Preserve the original save error.
    }
    throw error;
  }
}

function downloadBlob(blob, filename) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
}

loadPlayAfterRenderPreference();
loadCleanupPreferences();

// ---- AI motion settings (LTX-Video FLF2V) -----------------------------------

const AI_MOTION_PROMPT_KEY = "gooderer.aiMotionPrompt";
const AI_MOTION_STEPS_KEY = "gooderer.aiMotionSteps";

function loadAiMotionPreferences() {
  const storedPrompt = readStored(AI_MOTION_PROMPT_KEY);
  if (aiMotionPromptInput && storedPrompt !== null) {
    aiMotionPromptInput.value = storedPrompt;
  }
  const storedSteps = readStored(AI_MOTION_STEPS_KEY);
  if (aiMotionStepsInput && (storedSteps === "8" || storedSteps === "16")) {
    aiMotionStepsInput.value = storedSteps;
  }
}

function updateAiMotionVisibility() {
  if (!aiMotionGroup) return;
  aiMotionGroup.hidden = interpolationInput.value !== "ltxv";
}

function aiMotionSettings() {
  const rawPrompt = aiMotionPromptInput ? aiMotionPromptInput.value.trim() : "";
  const steps = aiMotionStepsInput && aiMotionStepsInput.value === "16" ? 16 : 8;
  return {
    prompt: rawPrompt || DEFAULT_AI_MOTION_PROMPT,
    steps,
  };
}

interpolationInput.addEventListener("change", updateAiMotionVisibility);
aiMotionPromptInput?.addEventListener("input", () => {
  writeStored(AI_MOTION_PROMPT_KEY, aiMotionPromptInput.value);
});
aiMotionStepsInput?.addEventListener("change", () => {
  writeStored(AI_MOTION_STEPS_KEY, aiMotionStepsInput.value === "16" ? "16" : "8");
});
loadAiMotionPreferences();
updateAiMotionVisibility();
// ---- Character 3D (.glb via ComfyUI Hunyuan3D-2mv Turbo) --------------------

const C3D_QUALITY_KEY = "gooderer.c3dQuality";
const C3D_REMOVE_BG_KEY = "gooderer.c3dAutoRemoveBgAi";

let glbViewer = null;
let lastGeneratedGlb = null; // { blob, filename }

function loadCharacter3dPreferences() {
  const q = readStored(C3D_QUALITY_KEY);
  if (c3dQualityInput && (q === "fast" || q === "detail")) {
    c3dQualityInput.value = q;
  }
  if (c3dRemoveBgInput) {
    // ON by default; only a saved "0" turns it off.
    c3dRemoveBgInput.checked = readStored(C3D_REMOVE_BG_KEY) !== "0";
  }
}

function frameLabel(item, idx) {
  return `#${String(idx + 1).padStart(2, "0")} · ${item.name}`;
}

function selectedFrameLabel() {
  const selIdx = items.findIndex((item) => item.id === selectedId);
  return selIdx >= 0
    ? `Selected frame (${frameLabel(items[selIdx], selIdx)})`
    : "Selected frame";
}

let c3dLastClipSignature = null;

function dismissCutoutPreviewForInputChange() {
  if (!c3dCutoutPreview) return;
  dismissCutoutPreview();
  setStatus("Cutout preview cleared because the angle images changed. Click Build 3D model to preview again.");
}

function syncCharacter3dViewSelects() {
  // Clip frames changed (added, removed, reordered, or a new selection): a paused
  // cutout preview may no longer match what the slots resolve to.
  const signature = `${selectedId || ""}|${items.map((item) => item.id).join(",")}`;
  if (c3dLastClipSignature !== null && signature !== c3dLastClipSignature) {
    dismissCutoutPreviewForInputChange();
  }
  c3dLastClipSignature = signature;
  const ids = new Set(items.map((item) => item.id));
  for (const viewName of CHARACTER_3D_VIEWS) {
    const select = c3dViewInputs[viewName];
    if (!select) continue;
    const prev = select.value;
    select.replaceChildren();

    const addOption = (value, text) => {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = text;
      select.append(opt);
    };

    addOption("", "None");
    addOption("__selected__", selectedFrameLabel());
    if (c3dSlotUploads[viewName]) {
      addOption("__upload__", `Uploaded · ${c3dSlotUploads[viewName].name}`);
    }
    items.forEach((item, idx) => addOption(item.id, frameLabel(item, idx)));

    if (c3dSlotUploads[viewName]) {
      select.value = "__upload__";
    } else if (prev === "__selected__") {
      select.value = "__selected__";
    } else if (prev && ids.has(prev)) {
      select.value = prev;
    } else if (!prev && viewName === "front" && select.dataset.initialized !== "1") {
      // Sensible default for a quick single-image test; "None" is always available.
      select.value = "__selected__";
    } else {
      select.value = "";
    }
    if (items.length) select.dataset.initialized = "1";
  }
  updateCharacter3dSlots();
}

function resolveCharacter3dSlot(viewName) {
  const upload = c3dSlotUploads[viewName];
  if (upload) return { kind: "upload", file: upload.file, name: upload.name };
  const select = c3dViewInputs[viewName];
  const val = select ? select.value : "";
  if (val === "__selected__") {
    const item = selectedItem();
    return item ? { kind: "clip", item, name: item.name } : null;
  }
  if (val && val !== "__upload__") {
    const item = items.find((entry) => entry.id === val);
    if (item) return { kind: "clip", item, name: item.name };
  }
  return null;
}

function hasAnyCharacter3dView() {
  return CHARACTER_3D_VIEWS.some((viewName) => Boolean(resolveCharacter3dSlot(viewName)));
}

function updateCharacter3dSlots() {
  for (const viewName of CHARACTER_3D_VIEWS) {
    const slot = c3dSlots[viewName];
    if (!slot?.root) continue;
    const resolved = resolveCharacter3dSlot(viewName);
    slot.root.classList.toggle("is-filled", Boolean(resolved));
    if (slot.status) {
      if (!resolved) {
        const val = c3dViewInputs[viewName]?.value;
        slot.status.textContent = val === "__selected__" ? "Empty · no frame selected in the clip" : "Empty · not used";
      } else if (resolved.kind === "upload") {
        slot.status.textContent = "Using uploaded image";
      } else {
        const idx = items.findIndex((entry) => entry.id === resolved.item.id);
        slot.status.textContent = `Using clip frame ${frameLabel(resolved.item, idx)}`;
      }
    }
    if (slot.uploadBtn) slot.uploadBtn.disabled = busy;
    if (slot.clearBtn) slot.clearBtn.disabled = busy;
  }
}

function clearCharacter3dSlotUpload(viewName, { resync = true } = {}) {
  const upload = c3dSlotUploads[viewName];
  if (!upload) return;
  URL.revokeObjectURL(upload.url);
  c3dSlotUploads[viewName] = null;
  const slot = c3dSlots[viewName];
  if (slot?.preview) slot.preview.hidden = true;
  if (slot?.thumb) slot.thumb.removeAttribute("src");
  if (slot?.name) slot.name.textContent = "";
  if (resync) syncCharacter3dViewSelects();
}

async function setCharacter3dSlotUpload(viewName, file) {
  if (!file) return;
  if (!isImage(file)) {
    setStatus(`${file.name || "That file"} is not a supported image for the ${viewName} view.`, true);
    return;
  }
  try {
    const bitmap = await createImageBitmap(file);
    bitmap.close();
  } catch {
    setStatus(`Could not read ${file.name} as an image for the ${viewName} view.`, true);
    logEvent("warn", `Character 3D: could not read ${file.name} for the ${viewName} slot.`);
    return;
  }
  dismissCutoutPreviewForInputChange();
  clearCharacter3dSlotUpload(viewName, { resync: false });
  const url = URL.createObjectURL(file);
  c3dSlotUploads[viewName] = { file, url, name: file.name };
  const slot = c3dSlots[viewName];
  if (slot?.thumb) slot.thumb.src = url;
  if (slot?.name) {
    slot.name.textContent = file.name;
    slot.name.title = file.name;
  }
  if (slot?.preview) slot.preview.hidden = false;
  syncCharacter3dViewSelects();
  updateButtons();
  logEvent("info", `Character 3D: uploaded ${file.name} into the ${viewName} slot (not added to the video clip).`);
}

for (const viewName of CHARACTER_3D_VIEWS) {
  const slot = c3dSlots[viewName];
  c3dViewInputs[viewName]?.addEventListener("change", () => {
    dismissCutoutPreviewForInputChange();
    const val = c3dViewInputs[viewName].value;
    if (val !== "__upload__" && c3dSlotUploads[viewName]) {
      clearCharacter3dSlotUpload(viewName);
    } else {
      updateCharacter3dSlots();
    }
    updateButtons();
  });
  slot.uploadBtn?.addEventListener("click", () => slot.uploadInput?.click());
  slot.uploadInput?.addEventListener("change", async () => {
    const file = slot.uploadInput.files?.[0];
    slot.uploadInput.value = "";
    if (file) await setCharacter3dSlotUpload(viewName, file);
  });
  slot.clearBtn?.addEventListener("click", () => {
    dismissCutoutPreviewForInputChange();
    clearCharacter3dSlotUpload(viewName, { resync: false });
    if (c3dViewInputs[viewName]) c3dViewInputs[viewName].value = "";
    syncCharacter3dViewSelects();
    updateButtons();
  });
  if (slot.root) {
    ["dragenter", "dragover"].forEach((type) => {
      slot.root.addEventListener(type, (event) => {
        if (!isFileDrag(event)) return;
        event.preventDefault();
        event.stopPropagation();
        slot.root.classList.add("dragover");
      });
    });
    slot.root.addEventListener("dragleave", () => slot.root.classList.remove("dragover"));
    slot.root.addEventListener("drop", async (event) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      slot.root.classList.remove("dragover");
      const file = [...(event.dataTransfer?.files || [])][0];
      if (file) await setCharacter3dSlotUpload(viewName, file);
    });
  }
}

function canvasToPngBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Could not encode view image to PNG."));
    }, "image/png");
  });
}

function normalizeGlbFilename(value) {
  let name = String(value || "")
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "-")
    .replace(/[. ]+$/g, "")
    .replace(/\.(mp4|glb)$/i, "");
  name = name.trim();
  return `${name || "gooderer-character"}.glb`;
}

async function saveGlbOutput(blob, filename) {
  if (typeof window.showSaveFilePicker === "function") {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [{
          description: "glTF Binary 3D model (.glb)",
          accept: { "model/gltf-binary": [".glb"] },
        }],
      });
      await saveBlobToHandle(blob, handle);
      return true;
    } catch (error) {
      if (error && error.name === "AbortError") return false;
      logEvent("warn", "Save dialog unavailable for .glb; falling back to browser download.", error);
    }
  }
  downloadBlob(blob, filename);
  return true;
}

function ensureGlbViewer() {
  if (glbViewer || !viewer3dCanvas) return glbViewer;
  glbViewer = new GlbViewer(viewer3dCanvas);
  return glbViewer;
}

function showGeneratedGlb(result, suggestedFilename) {
  if (!viewer3dPanel || !viewer3dCanvas) return;
  lastGeneratedGlb = { blob: result.blob, filename: suggestedFilename };
  viewer3dPanel.hidden = false;
  viewer3dWireBtn?.classList.remove("is-active");
  viewer3dSpinBtn?.classList.remove("is-active");

  let statsText = "";
  try {
    const viewer = ensureGlbViewer();
    viewer.setWireframe(false);
    viewer.setTurntable(false);
    viewer.resize();
    const stats = viewer.loadGlb(result.arrayBuffer);
    statsText = ` · ${stats.triangleCount.toLocaleString()} tris`;
  } catch (error) {
    logEvent("warn", "3D preview unavailable in this browser; you can still save the .glb for Blender.", error);
    statsText = " · preview unavailable (save .glb for Blender)";
  }

  if (viewer3dMeta) {
    const viewsLabel = result.views.join(", ");
    viewer3dMeta.textContent =
      `${result.viewCount} view${result.viewCount === 1 ? "" : "s"} (${viewsLabel})${statsText} · ${formatBytes(result.blob.size)} · geometry-only GLB`;
  }
  viewer3dPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

// Step 1 cutout preview waiting for Continue / Build with originals / Cancel.
let c3dCutoutPreview = null; // { originalBlobs, cutoutBlobs, urls: string[] }

const C3D_VIEW_LABELS = { front: "Front", left: "Left", back: "Back", right: "Right" };

function dismissCutoutPreview() {
  if (c3dCutoutPreview) {
    for (const url of c3dCutoutPreview.urls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
    }
    c3dCutoutPreview = null;
  }
  c3dCutoutGrid?.replaceChildren();
  if (c3dCutoutStep) c3dCutoutStep.hidden = true;
}

function showCutoutPreview(originalBlobs, cutouts) {
  dismissCutoutPreview();
  const cutoutBlobs = {};
  const urls = [];
  for (const viewName of CHARACTER_3D_VIEWS) {
    const cutout = cutouts?.[viewName];
    if (!cutout?.blob) continue;
    cutoutBlobs[viewName] = cutout.blob;
    if (!c3dCutoutGrid) continue;
    const url = URL.createObjectURL(cutout.blob);
    urls.push(url);
    const card = document.createElement("figure");
    card.className = "c3d-cutout-card";
    const frame = document.createElement("div");
    frame.className = "c3d-cutout-frame";
    const img = document.createElement("img");
    img.src = url;
    img.alt = `${C3D_VIEW_LABELS[viewName]} view after AI background removal`;
    frame.append(img);
    const label = document.createElement("figcaption");
    label.className = "c3d-cutout-label";
    label.textContent = C3D_VIEW_LABELS[viewName];
    card.append(frame, label);
    c3dCutoutGrid.append(card);
  }
  c3dCutoutPreview = { originalBlobs, cutoutBlobs, urls };
  if (c3dCutoutStep) {
    c3dCutoutStep.hidden = false;
    c3dCutoutStep.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

async function prepareCharacter3dViewBlobs(viewSources, currentJob) {
  const cleanup = cleanupSettings();
  let cleanedCanvases = null;
  const usesClipFrames = Object.values(viewSources).some((v) => v.kind === "clip");
  if (usesClipFrames && items.length && cleanupActive(cleanup)) {
    setStatus("Applying frame cleanup to character views…");
    const { width, height } = outputSize();
    const processed = await getCleanedFrames(width, height, cleanup);
    if (currentJob !== jobId) return null;
    cleanedCanvases = processed?.canvases || null;
  }

  const viewBlobs = {};
  for (const viewName of CHARACTER_3D_VIEWS) {
    const source = viewSources[viewName];
    if (!source) continue;
    setStatus(`Preparing ${viewName} view…`);
    const idx = source.kind === "clip" ? items.findIndex((entry) => entry.id === source.item.id) : -1;
    const cleanedCanvas = cleanedCanvases && idx >= 0 ? cleanedCanvases[idx] : null;
    let preparedCanvas;
    if (cleanedCanvas) {
      preparedCanvas = prepareViewImageCanvas(cleanedCanvas, { size: 512, removeSolidBackground: false });
    } else {
      const bitmap = await createImageBitmap(source.kind === "clip" ? source.item.file : source.file);
      try {
        preparedCanvas = prepareViewImageCanvas(bitmap, { size: 512, removeSolidBackground: false });
      } finally {
        bitmap.close();
      }
    }
    if (currentJob !== jobId) return null;
    viewBlobs[viewName] = await canvasToPngBlob(preparedCanvas);
  }
  return viewBlobs;
}

// Runs Hunyuan3D. `inputLabel` is only used for the log.
async function runCharacter3dBuild(viewBlobs, { removeBackground, currentJob, inputLabel }) {
  const quality = c3dQualityInput?.value === "detail" ? "detail" : "fast";
  const glbFilename = normalizeGlbFilename(filenameInput.value);
  const provider = new LocalCharacter3dProvider({
    address: comfyAddressInput.value,
    onLog: logEvent,
  });
  activeProvider = provider;
  logEvent("info", "Character 3D: starting Hunyuan3D-2mv build.", {
    quality,
    removeBackground: Boolean(removeBackground),
    input: inputLabel,
    views: Object.keys(viewBlobs),
  });

  const result = await provider.generateGlb(
    viewBlobs,
    {
      quality,
      removeBackground,
      onProgress: (fraction) => {
        if (currentJob === jobId) setProgress(fraction, 1);
      },
    },
    (message) => {
      if (currentJob === jobId) setStatus(message);
    },
  );

  if (currentJob !== jobId) {
    logEvent("warn", "Character 3D build was canceled.");
    return;
  }

  setProgress(1, 1);
  setStatus(`3D model ready (${formatBytes(result.blob.size)}) — spin below or click Save .glb.`);
  logEvent("info", `Character 3D finished: ${result.filename} (${formatBytes(result.blob.size)}).`, {
    checkpoint: result.checkpoint,
    views: result.views,
    preset: result.preset.label,
    input: inputLabel,
  });
  showGeneratedGlb(result, glbFilename);
}

async function buildCharacter3d() {
  if (busy) return;
  stopPreview();
  dismissCutoutPreview();

  const viewSources = {};
  for (const viewName of CHARACTER_3D_VIEWS) {
    const resolved = resolveCharacter3dSlot(viewName);
    if (resolved) viewSources[viewName] = resolved;
  }
  if (!Object.keys(viewSources).length) {
    setStatus("Fill at least one angle slot (Front, Left, Back, or Right) with a clip frame or an uploaded image.", true);
    return;
  }

  const quality = c3dQualityInput?.value === "detail" ? "detail" : "fast";
  const removeBackground = c3dRemoveBgInput ? Boolean(c3dRemoveBgInput.checked) : true;
  const cleanup = cleanupSettings();

  const currentJob = ++jobId;
  busy = true;
  updateButtons();
  setProgress(0, 1);

  logEvent("info", `Starting Character 3D (.glb) build via ComfyUI Hunyuan3D-2mv.`, {
    views: Object.fromEntries(Object.entries(viewSources).map(([k, v]) => [k, `${v.name} (${v.kind === "upload" ? "uploaded" : "clip"})`])),
    quality,
    autoRemoveBackgroundAi: removeBackground,
    cutoutPreviewStep: removeBackground,
    cleanup: describeCleanupSettings(cleanup),
    comfyAddress: comfyAddressInput.value,
  });

  try {
    const viewBlobs = await prepareCharacter3dViewBlobs(viewSources, currentJob);
    if (!viewBlobs || currentJob !== jobId) return;

    if (removeBackground) {
      // Step 1: CPU-only AI background removal, then pause for review.
      const preview = await runBackgroundRemovalPreview({
        address: comfyAddressInput.value,
        views: viewBlobs,
        onProvider: (provider) => {
          if (currentJob === jobId) activeProvider = provider;
        },
        onProgress: (fraction) => {
          if (currentJob === jobId) setProgress(fraction, 1);
        },
        onStatus: (message) => {
          if (currentJob === jobId) setStatus(message);
        },
      });
      if (currentJob !== jobId) {
        logEvent("warn", "Character 3D cutout preview was canceled.");
        return;
      }
      showCutoutPreview(viewBlobs, preview.cutouts);
      setStatus("Step 1 done — review the cutouts below, then Continue to 3D build, build with the originals, or Cancel.");
      logEvent("info", "Character 3D paused after Step 1 (cutout preview). Waiting for Continue, originals, or Cancel.", {
        promptId: preview.promptId,
        views: Object.keys(preview.cutouts),
      });
      return;
    }

    await runCharacter3dBuild(viewBlobs, {
      removeBackground: false,
      currentJob,
      inputLabel: "original views (AI background removal off)",
    });
  } catch (error) {
    if (currentJob === jobId) {
      const message = error instanceof Error ? error.message : String(error || "3D generation failed.");
      logEvent("error", "Character 3D build failed.", error instanceof Error ? (error.stack || message) : message);
      setStatus(`3D build failed: ${message.split("\n")[0]} See the Log below for details.`, true);
      revealLog();
    }
  } finally {
    if (currentJob === jobId) {
      activeProvider = null;
      busy = false;
      clearProgress();
      updateButtons();
    }
  }
}

async function continueCharacter3dFromCutouts(useCutouts) {
  if (busy || !c3dCutoutPreview) return;
  const pending = c3dCutoutPreview;
  const viewBlobs = useCutouts ? pending.cutoutBlobs : pending.originalBlobs;
  dismissCutoutPreview();
  stopPreview();

  const currentJob = ++jobId;
  busy = true;
  updateButtons();
  setProgress(0, 1);
  setStatus(useCutouts
    ? "Step 2: building the 3D model from the approved cutouts…"
    : "Step 2: building the 3D model from the original views (cutouts skipped)…");

  try {
    await runCharacter3dBuild(viewBlobs, {
      removeBackground: false,
      currentJob,
      inputLabel: useCutouts ? "approved Step 1 cutouts" : "original views (cutouts skipped)",
    });
  } catch (error) {
    if (currentJob === jobId) {
      const message = error instanceof Error ? error.message : String(error || "3D generation failed.");
      logEvent("error", "Character 3D build failed.", error instanceof Error ? (error.stack || message) : message);
      setStatus(`3D build failed: ${message.split("\n")[0]} See the Log below for details.`, true);
      revealLog();
    }
  } finally {
    if (currentJob === jobId) {
      activeProvider = null;
      busy = false;
      clearProgress();
      updateButtons();
    }
  }
}

c3dCutoutContinueBtn?.addEventListener("click", () => continueCharacter3dFromCutouts(true));
c3dCutoutOriginalsBtn?.addEventListener("click", () => continueCharacter3dFromCutouts(false));
c3dCutoutCancelBtn?.addEventListener("click", () => {
  if (!c3dCutoutPreview) return;
  dismissCutoutPreview();
  logEvent("info", "Character 3D cutout preview canceled; nothing was built.");
  setStatus("Cutout preview canceled. Adjust the angle images or click Build 3D model to start again.");
});

c3dBuildBtn?.addEventListener("click", buildCharacter3d);
c3dQualityInput?.addEventListener("change", () => {
  writeStored(C3D_QUALITY_KEY, c3dQualityInput.value === "detail" ? "detail" : "fast");
});
c3dRemoveBgInput?.addEventListener("change", () => {
  writeStored(C3D_REMOVE_BG_KEY, c3dRemoveBgInput.checked ? "1" : "0");
  if (!c3dRemoveBgInput.checked && c3dCutoutPreview) {
    dismissCutoutPreview();
    setStatus("Cutout preview cleared because Auto-remove background (AI) was turned off.");
  }
});
viewer3dWireBtn?.addEventListener("click", () => {
  if (!glbViewer) return;
  const next = !glbViewer.wireframe;
  glbViewer.setWireframe(next);
  viewer3dWireBtn.classList.toggle("is-active", next);
});
viewer3dSpinBtn?.addEventListener("click", () => {
  if (!glbViewer) return;
  const next = !glbViewer.turntable;
  glbViewer.setTurntable(next);
  viewer3dSpinBtn.classList.toggle("is-active", next);
});
viewer3dResetBtn?.addEventListener("click", () => {
  glbViewer?.resetCamera();
});
viewer3dSaveBtn?.addEventListener("click", async () => {
  if (!lastGeneratedGlb) return;
  const savedOk = await saveGlbOutput(lastGeneratedGlb.blob, lastGeneratedGlb.filename);
  if (savedOk) {
    setStatus(`Saved ${lastGeneratedGlb.filename} · ${formatBytes(lastGeneratedGlb.blob.size)}`);
    logEvent("info", `Saved 3D model ${lastGeneratedGlb.filename} (${formatBytes(lastGeneratedGlb.blob.size)}).`);
  }
});
viewer3dCloseBtn?.addEventListener("click", () => {
  if (viewer3dPanel) viewer3dPanel.hidden = true;
  if (glbViewer) glbViewer.setTurntable(false);
  viewer3dSpinBtn?.classList.remove("is-active");
});

for (const button of [copyLogBtn, downloadLogBtn, clearLogBtn]) {
  button?.addEventListener("click", (event) => event.stopPropagation());
}

// ---------------------------------------------------------------------------
// Collapsible containers: remember each panel's open/closed state.
// ---------------------------------------------------------------------------
const COLLAPSE_STORAGE_PREFIX = "gooderer.collapsed.";

function readCollapsedPreference(key) {
  try {
    const stored = localStorage.getItem(COLLAPSE_STORAGE_PREFIX + key);
    if (stored === "1") return true;
    if (stored === "0") return false;
  } catch {
    // Storage unavailable (private mode); fall back to the default.
  }
  return null;
}

function writeCollapsedPreference(key, collapsed) {
  try {
    localStorage.setItem(COLLAPSE_STORAGE_PREFIX + key, collapsed ? "1" : "0");
  } catch {
    // Ignore storage failures.
  }
}

function setupCollapsiblePanels() {
  document.querySelectorAll("details[data-collapse-key]").forEach((panel) => {
    const key = panel.dataset.collapseKey;
    const defaultCollapsed = panel.dataset.collapseDefault === "closed";
    const stored = readCollapsedPreference(key);
    panel.open = !(stored === null ? defaultCollapsed : stored);
    const summary = panel.querySelector(":scope > summary");
    const syncAria = () => summary?.setAttribute("aria-expanded", panel.open ? "true" : "false");
    syncAria();
    panel.addEventListener("toggle", () => {
      syncAria();
      writeCollapsedPreference(key, !panel.open);
    });
    // Buttons inside a header (Save, Close, Copy log…) must not toggle the panel.
    summary?.querySelectorAll("button, a, input, select").forEach((control) => {
      control.addEventListener("click", (event) => event.stopPropagation());
    });
  });
}

setupCollapsiblePanels();

// ---------------------------------------------------------------------------
// Shutdown: stop the Gooderer local server and ComfyUI.
// ---------------------------------------------------------------------------
const shutdownBtn = document.querySelector("#shutdown-btn");
const shutdownConfirm = document.querySelector("#shutdown-confirm");
const shutdownConfirmBtn = document.querySelector("#shutdown-confirm-btn");
const shutdownCancelBtn = document.querySelector("#shutdown-cancel-btn");
const shutdownScreen = document.querySelector("#shutdown-screen");
let shutdownConfirmTimer = null;

function hideShutdownConfirm() {
  if (shutdownConfirm) shutdownConfirm.hidden = true;
  if (shutdownBtn) shutdownBtn.hidden = false;
  if (shutdownConfirmTimer) clearTimeout(shutdownConfirmTimer);
  shutdownConfirmTimer = null;
}

function showShutdownConfirm() {
  if (!shutdownConfirm || !shutdownBtn) return;
  shutdownConfirm.hidden = false;
  shutdownBtn.hidden = true;
  shutdownConfirmBtn?.focus();
  shutdownConfirmTimer = setTimeout(hideShutdownConfirm, 8000);
}

function showShutdownScreen(note) {
  if (!shutdownScreen) return;
  if (note) {
    const p = shutdownScreen.querySelector("p");
    if (p) p.textContent = note;
  }
  shutdownScreen.hidden = false;
  document.title = "Gooderer (shut down)";
}

async function shutdownGooderer() {
  hideShutdownConfirm();
  if (shutdownBtn) shutdownBtn.disabled = true;
  setStatus("Shutting down Gooderer and ComfyUI…");
  logEvent("info", "Shutdown requested: stopping the Gooderer server and ComfyUI.");
  try {
    const response = await fetch("./api/shutdown", {
      method: "POST",
      headers: { "X-Gooderer-Shutdown": "1" },
      cache: "no-store",
    });
    if (response.status === 404 || response.status === 405) {
      throw new Error("This Gooderer server does not support shutdown. Restart it with start-local.bat after updating, or close its window.");
    }
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`Shutdown failed (HTTP ${response.status}). ${body}`.trim());
    }
    const result = await response.json().catch(() => ({}));
    logEvent("info", "Gooderer server accepted the shutdown request.", result);
    showShutdownScreen();
  } catch (error) {
    // The server may close the connection while exiting; confirm it is really gone.
    if (error instanceof TypeError) {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      try {
        await fetch(`./index.html?shutdown-check=${Date.now()}`, { cache: "no-store" });
      } catch {
        showShutdownScreen();
        return;
      }
    }
    const message = error instanceof Error ? error.message : String(error);
    logEvent("error", `Shutdown failed: ${message}`);
    setStatus(`Shutdown failed: ${message}`, true);
    if (shutdownBtn) shutdownBtn.disabled = false;
  }
}

shutdownBtn?.addEventListener("click", showShutdownConfirm);
shutdownCancelBtn?.addEventListener("click", hideShutdownConfirm);
shutdownConfirmBtn?.addEventListener("click", shutdownGooderer);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && shutdownConfirm && !shutdownConfirm.hidden) hideShutdownConfirm();
});

loadCharacter3dPreferences();
syncCharacter3dViewSelects();

updateSummary();
applyStageLook();
updateButtons();
