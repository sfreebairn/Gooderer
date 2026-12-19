import test from "node:test";
import assert from "node:assert/strict";
import {
  createInterpolationWorkflow,
  computeLtxvDimensions,
  computeLtxvFrameCount,
  deduplicatePairFrames,
  createLtxvFlf2vWorkflow,
  createLtxvMultiGuideWorkflow,
  planContinuousLtxvWindows,
} from "../local-frame-interpolation.js";
import {
  CHARACTER_3D_PRESETS,
  createHunyuan3dMvWorkflow,
} from "../local-character-3d.js";

test("RIFE and FILM interpolation workflows build valid node graphs", () => {
  const rife = createInterpolationWorkflow(["a.png", "b.png"], {
    engine: "RIFE",
    multiplier: 2,
    frameRate: 24,
  });
  const rifeTypes = Object.values(rife.workflow).map((n) => n.class_type);
  assert.ok(rifeTypes.includes("RIFE VFI"));
  assert.ok(rifeTypes.includes("VHS_VideoCombine"));
  assert.ok(rife.workflow[rife.outputNodeId]);

  const film = createInterpolationWorkflow(["a.png", "b.png", "c.png"], {
    engine: "FILM",
    multiplier: 4,
    frameRate: 30,
  });
  const filmTypes = Object.values(film.workflow).map((n) => n.class_type);
  assert.ok(filmTypes.includes("FILM VFI"));
  assert.ok(filmTypes.includes("VHS_VideoCombine"));
});

test("computeLtxvFrameCount obeys the 8*k + 1 rule", () => {
  for (const seconds of [0.2, 0.5, 1, 1.5, 2, 3, 5]) {
    for (const fps of [12, 24, 30]) {
      const count = computeLtxvFrameCount(seconds, fps);
      assert.ok(count >= 9 && count <= 65, `count ${count} out of bounds`);
      assert.equal((count - 1) % 8, 0, `count ${count} must be 8k+1`);
    }
  }
});

test("computeLtxvDimensions stays multiple of 32 within pixel budget", () => {
  const d1 = computeLtxvDimensions(1920, 1080);
  assert.equal(d1.width % 32, 0);
  assert.equal(d1.height % 32, 0);
  assert.ok(d1.width * d1.height <= 768 * 512);

  const d2 = computeLtxvDimensions(1080, 1920);
  assert.equal(d2.width % 32, 0);
  assert.equal(d2.height % 32, 0);
  assert.ok(d2.width * d2.height <= 768 * 512);
});

test("createLtxvFlf2vWorkflow builds valid start/end LTXVAddGuide graph", () => {
  const { workflow, outputNodeId } = createLtxvFlf2vWorkflow({
    startImage: "start.png",
    endImage: "end.png",
    width: 768,
    height: 512,
    frameCount: 25,
    frameRate: 24,
    steps: 8,
    seed: 123,
  });
  assert.equal(workflow["9"].class_type, "LTXVAddGuide");
  assert.equal(workflow["9"].inputs.frame_idx, 0);
  assert.equal(workflow["10"].class_type, "LTXVAddGuide");
  assert.equal(workflow["10"].inputs.frame_idx, -1);
  assert.equal(workflow[outputNodeId].class_type, "PreviewImage");
});

test("createLtxvMultiGuideWorkflow chains LTXVAddGuide cleanly with valid node links", () => {
  const images = ["f1.png", "f2.png", "f3.png", "f4.png", "f5.png"];
  const { workflow, outputNodeId } = createLtxvMultiGuideWorkflow({
    images,
    width: 768,
    height: 512,
    frameCount: 65,
    frameRate: 24,
    prompt: "smooth orbit",
    steps: 8,
    seed: 77,
  });

  const guides = Object.entries(workflow)
    .filter(([, node]) => node.class_type === "LTXVAddGuide")
    .map(([id, node]) => ({ id, ...node }));
  assert.equal(guides.length, images.length);
  assert.equal(guides[0].inputs.frame_idx, 0);
  assert.equal(guides[guides.length - 1].inputs.frame_idx, -1);

  // Intermediate guides are strictly increasing within (0, frameCount - 1)
  for (let i = 1; i < guides.length - 1; i += 1) {
    const idx = guides[i].inputs.frame_idx;
    assert.ok(idx > 0 && idx < 64, `intermediate guide idx ${idx} out of range`);
    if (i > 1) {
      assert.ok(idx > guides[i - 1].inputs.frame_idx);
    }
  }

  // Every node link references an existing node id in the workflow
  for (const [nodeId, node] of Object.entries(workflow)) {
    for (const [inputName, val] of Object.entries(node.inputs || {})) {
      if (Array.isArray(val) && val.length === 2 && typeof val[0] === "string") {
        assert.ok(
          workflow[val[0]],
          `Node ${nodeId} input ${inputName} references missing node ${val[0]}`
        );
      }
    }
  }

  assert.equal(workflow[outputNodeId].class_type, "PreviewImage");
});

test("planContinuousLtxvWindows caps every window at <= 81 frames and overlaps cleanly", () => {
  // Small sequence fits in one continuous pass
  const single = planContinuousLtxvWindows(5, 0.5, 24, 81);
  assert.equal(single.length, 1);
  assert.deepEqual(single[0].imageIndices, [0, 1, 2, 3, 4]);
  assert.ok(single[0].frameCount <= 81);
  assert.equal((single[0].frameCount - 1) % 8, 0);

  // Larger sequence splits into overlapping windows with no gaps or missed keyframes
  const multi = planContinuousLtxvWindows(10, 1.0, 24, 81);
  assert.ok(multi.length > 1);
  assert.equal(multi[0].startImageIndex, 0);
  assert.equal(multi[multi.length - 1].endImageIndex, 9);
  for (let i = 0; i < multi.length; i += 1) {
    const w = multi[i];
    assert.ok(w.frameCount >= 9 && w.frameCount <= 81);
    assert.equal((w.frameCount - 1) % 8, 0);
    assert.ok(w.imageIndices.length >= 2);
    if (i > 0) {
      assert.equal(w.startImageIndex, multi[i - 1].endImageIndex);
    }
  }

  // deduplicatePairFrames drops boundary duplicate cleanly
  const stitched = deduplicatePairFrames([
    ["a", "b", "c"],
    ["c", "d", "e"],
  ]);
  assert.deepEqual(stitched, ["a", "b", "c", "d", "e"]);
});

test("Hunyuan3D-2mv Turbo workflow uses required turbo parameters", () => {
  assert.equal(CHARACTER_3D_PRESETS.fast.steps, 16);
  assert.equal(CHARACTER_3D_PRESETS.detail.steps, 24);

  const fastWf = createHunyuan3dMvWorkflow({
    views: { front: "front.png", left: "left.png" },
    quality: "fast",
  });
  const fastGraph = fastWf.workflow || fastWf;
  const nodes = Object.values(fastGraph);
  const ksampler = nodes.find((n) => n.class_type === "KSampler");
  const fluxGuidance = nodes.find((n) => n.class_type === "FluxGuidance");
  const voxel = nodes.find((n) => n.class_type === "VoxelToMesh");

  assert.ok(ksampler, "KSampler node missing");
  assert.equal(ksampler.inputs.cfg, 1.0);
  assert.equal(ksampler.inputs.steps, 16);

  assert.ok(fluxGuidance, "FluxGuidance node missing");
  assert.equal(fluxGuidance.inputs.guidance, 3.5);

  assert.ok(voxel, "VoxelToMesh node missing");
  assert.equal(voxel.inputs.threshold, 0.5);

  const detailWf = createHunyuan3dMvWorkflow({
    views: { front: "front.png" },
    quality: "detail",
  });
  const detailGraph = detailWf.workflow || detailWf;
  const detailSampler = Object.values(detailGraph).find((n) => n.class_type === "KSampler");
  assert.equal(detailSampler.inputs.steps, 24);
});
