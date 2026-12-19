# Gooderer Roadmap

Gooderer ("make old videos gooder") is a local-first tool for upgrading old video: starting from still frames and AI-generated motion, and growing toward replacing the characters, props, backgrounds, and voices in full video clips.

This roadmap lays out the project as small, testable iterations numbered 1 through 9, plus Iteration 4b between Iterations 4 and 5. Each iteration builds on the one before it, and each is tracked by a GitHub milestone.

## Vision and principles

- **100% local.** Every model runs on the user's own machine through a local ComfyUI install. There are no cloud APIs, API tokens, or content filters, and no footage leaves the computer.
- **Consumer hardware.** Features are designed to fit an 11 GB consumer GPU such as the NVIDIA GTX 1080 Ti, with CPU fallback where practical.
- **Small, testable iterations.** Each iteration ships as one or more focused pull requests that can be tried end to end before the next one starts.
- **Committed regression tests.** A zero-dependency `tests/` suite (Node and Python) runs with `node --test tests/*.test.mjs` and `python3 -m unittest discover -s tests`, so every change re-verifies earlier features. The suite lands with Iteration 3b ([#17](https://github.com/sfreebairn/Gooderer/pull/17)).

## Status summary

| Iteration | Focus | Status | Pull requests | Milestone | Issues |
| --- | --- | --- | --- | --- | --- |
| 1 | Core photo-to-video and frame cleanup | Done | [#1](https://github.com/sfreebairn/Gooderer/pull/1)–[#12](https://github.com/sfreebairn/Gooderer/pull/12) | [Milestone 1](https://github.com/sfreebairn/Gooderer/milestone/1) | — |
| 2 | Local AI interpolation and motion (RIFE / FILM / LTX) | Done | [#13](https://github.com/sfreebairn/Gooderer/pull/13) | [Milestone 2](https://github.com/sfreebairn/Gooderer/milestone/2) | — |
| 3a | Character 3D sculpting and cutout editor | Done | [#14](https://github.com/sfreebairn/Gooderer/pull/14), [#15](https://github.com/sfreebairn/Gooderer/pull/15) | [Milestone 3](https://github.com/sfreebairn/Gooderer/milestone/3) | — |
| 3b | 3D-to-video, local texturing, and continuous LTX | In progress | [#16](https://github.com/sfreebairn/Gooderer/pull/16) merged, [#17](https://github.com/sfreebairn/Gooderer/pull/17) draft | [Milestone 4](https://github.com/sfreebairn/Gooderer/milestone/4) | — |
| 4 | Scene asset swap (frames) | Planned | — | [Milestone 5](https://github.com/sfreebairn/Gooderer/milestone/5) | [#18](https://github.com/sfreebairn/Gooderer/issues/18), [#19](https://github.com/sfreebairn/Gooderer/issues/19) |
| 4b | LAN and mobile access (phone or tablet over home Wi-Fi or Tailscale) | Planned | — | [Milestone 11](https://github.com/sfreebairn/Gooderer/milestone/11) | [#31](https://github.com/sfreebairn/Gooderer/issues/31), [#32](https://github.com/sfreebairn/Gooderer/issues/32) |
| 5 | Single-scene video clip upgrade | Planned | — | [Milestone 6](https://github.com/sfreebairn/Gooderer/milestone/6) | [#20](https://github.com/sfreebairn/Gooderer/issues/20), [#21](https://github.com/sfreebairn/Gooderer/issues/21) |
| 6 | Multi-scene full video pipeline | Planned | — | [Milestone 7](https://github.com/sfreebairn/Gooderer/milestone/7) | [#22](https://github.com/sfreebairn/Gooderer/issues/22), [#23](https://github.com/sfreebairn/Gooderer/issues/23) |
| 7 | Preserve original audio | Planned | — | [Milestone 8](https://github.com/sfreebairn/Gooderer/milestone/8) | [#24](https://github.com/sfreebairn/Gooderer/issues/24), [#25](https://github.com/sfreebairn/Gooderer/issues/25) |
| 8 | Local voice replacement | Planned | — | [Milestone 9](https://github.com/sfreebairn/Gooderer/milestone/9) | [#26](https://github.com/sfreebairn/Gooderer/issues/26), [#27](https://github.com/sfreebairn/Gooderer/issues/27) |
| 9 | Local translate and dub | Planned | — | [Milestone 10](https://github.com/sfreebairn/Gooderer/milestone/10) | [#28](https://github.com/sfreebairn/Gooderer/issues/28), [#29](https://github.com/sfreebairn/Gooderer/issues/29) |

See [all milestones](https://github.com/sfreebairn/Gooderer/milestones) and [all issues](https://github.com/sfreebairn/Gooderer/issues) on GitHub.

## Iterations

### Iteration 1: Core photo-to-video and frame cleanup (done)

The foundation. Load a sequence of still images, arrange their order, preview them, and export an MP4 through local ComfyUI. Supporting work made the Windows install reliable (Python version handling, model downloads, CUDA/CPU detection, MP4 output), added an activity and error log, and added optional frame cleanup: auto-align, brightness matching, denoise, and sharpen. Delivered in [#1](https://github.com/sfreebairn/Gooderer/pull/1)–[#12](https://github.com/sfreebairn/Gooderer/pull/12).

### Iteration 2: Local AI interpolation and motion (done)

Smooth motion between stills. RIFE 4.9 and FILM provide optical-flow interpolation, and LTX-Video 0.9.8 2B Distilled adds first/last-frame AI motion for larger pose changes where optical flow warps. LTX is tuned for 11 GB GPUs, with the T5 text encoder running on CPU RAM. Delivered in [#13](https://github.com/sfreebairn/Gooderer/pull/13).

### Iteration 3a: Character 3D sculpting and cutout editor (done)

Turn character images into 3D. Hunyuan3D-2mv Turbo builds a .glb mesh locally from 1–4 angle images, with AI background removal, a cutout editor, and a built-in 3D viewer. Also added a progress ETA, clean Shutdown, and collapsible sections. Delivered in [#14](https://github.com/sfreebairn/Gooderer/pull/14) and [#15](https://github.com/sfreebairn/Gooderer/pull/15).

### Iteration 3b: 3D-to-video, local texturing, and continuous LTX (in progress)

Bring the 3D model back into video. Part 1 ([#16](https://github.com/sfreebairn/Gooderer/pull/16), merged) loads an existing .glb, captures the current view, and renders turntables straight into the video frame list. Part 2 ([#17](https://github.com/sfreebairn/Gooderer/pull/17), draft) adds offline photo texturing of the .glb, continuous multi-keyframe LTX pacing to remove stop-start pauses between frame pairs, and the committed regression test suite.

### Iteration 4: Scene asset swap (frames) (planned)

Replace assets in uploaded scene frames.

- [#18](https://github.com/sfreebairn/Gooderer/issues/18): Clean background plate extraction and local inpainting. Mask out old characters and props with BiRefNet, inpaint the background behind them locally, and optionally restyle or upscale the background.
- [#19](https://github.com/sfreebairn/Gooderer/issues/19): Interactive 3D/2D asset staging and LTX scene harmonization. Place, scale, and rotate upgraded .glb characters and replacement props on the clean plate, export the composited keyframes, and run a local LTX pass so lighting and shadows blend.

### Iteration 4b: LAN and mobile access (planned)

Use Gooderer from a phone or tablet. The PC keeps doing all the work; the phone just opens Gooderer in its browser over home Wi-Fi, or from anywhere through a private Tailscale connection.

- [#31](https://github.com/sfreebairn/Gooderer/issues/31): Same-origin `/comfy/` proxy and opt-in LAN bind in local server. Proxy ComfyUI HTTP and WebSocket traffic through Gooderer's local server (`start.ps1`) so the phone only connects to one URL while ComfyUI stays bound to `127.0.0.1`, add an opt-in LAN startup flag with Windows Firewall and Tailscale HTTPS instructions, and default the UI to the same-origin proxy when opened from another device.
- [#32](https://github.com/sfreebairn/Gooderer/issues/32): Mobile-friendly touch layout and non-HTTPS video export fallback. Make the 3D viewer (orbit and pinch-zoom), the cutout touch-up brush, and Order reordering work with touch on phone screens, and handle mobile WebCodecs / secure-context limits on video export with Tailscale HTTPS guidance or a local server-side FFmpeg fallback.

### Iteration 5: Single-scene video clip upgrade (planned)

Move from still frames to a short clip of one scene.

- [#20](https://github.com/sfreebairn/Gooderer/issues/20): Short video clip intake and automatic keyframe extraction. Load a single-scene MP4 or WebM, scrub the timeline, and extract candidate keyframes by motion or interval without manual screenshots.
- [#21](https://github.com/sfreebairn/Gooderer/issues/21): Reusable local Asset Library and cross-frame asset staging. Save and reuse .glb characters and props across shots, stage and track swapped assets across the extracted keyframes, and render the upgraded scene with LTX Continuous.

### Iteration 6: Multi-scene full video pipeline (planned)

Handle longer videos made of several scenes.

- [#22](https://github.com/sfreebairn/Gooderer/issues/22): Long-form video intake and automatic scene detection/splitting. Load a longer video, detect scene cuts locally, and split it into an editable scene list.
- [#23](https://github.com/sfreebairn/Gooderer/issues/23): Per-scene upgrade queue and seamless full-video reassembly. Upgrade scenes independently with the shared Asset Library, then stitch them back into one complete MP4 with consistent resolution and frame rate.

### Iteration 7: Preserve original audio (planned)

Keep the soundtrack of the source video.

- [#24](https://github.com/sfreebairn/Gooderer/issues/24): Original audio demux and frame-accurate scene timing map. Extract the source audio locally and preserve exact timestamps across scene splits and edits.
- [#25](https://github.com/sfreebairn/Gooderer/issues/25): Reassembled video audio remux and A/V sync verification. Remux the original audio cleanly into the final upgraded video with verified sync.

### Iteration 8: Local voice replacement (planned)

Give characters new voices while keeping music and sound effects.

- [#26](https://github.com/sfreebairn/Gooderer/issues/26): Local audio stem separation (dialogue vs. music & SFX). Split the original audio locally so music and sound effects stay intact.
- [#27](https://github.com/sfreebairn/Gooderer/issues/27): Per-character local voice synthesis and stem remixing. Transcribe and assign speaker lines locally, generate replacement voices with local TTS or voice cloning, and remix with the original music and SFX.

### Iteration 9: Local translate and dub (planned)

Dub the upgraded video into other languages.

- [#28](https://github.com/sfreebairn/Gooderer/issues/28): Local speech-to-text and script translation with timing constraints. Local Whisper-class transcription and local translation that preserve line duration and pacing.
- [#29](https://github.com/sfreebairn/Gooderer/issues/29): Timed multilingual local voice dubbing and final mix. Synthesize translated character voices locally, aligned to scene timing, and remix with the original music and SFX.
