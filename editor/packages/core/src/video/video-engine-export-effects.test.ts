import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../types/project";
import type { Clip, Effect, Transform } from "../types/timeline";
import { STABILIZATION_ANALYSIS_VERSION } from "./stabilization/types";
import type {
  ClipColorGrading,
  ColorWheelValues,
  CurvesValues,
  HSLValues,
} from "./color-grading-engine";

const mocks = vi.hoisted(() => {
  const effectsInitialize = vi.fn();
  const effectsApply = vi.fn();
  const effectsDispose = vi.fn();
  const colorGradingInitialize = vi.fn();
  const applyColorWheels = vi.fn();
  const applyCpuGrading = vi.fn();
  const colorGradingDispose = vi.fn();

  return {
    effectsInitialize,
    effectsApply,
    effectsDispose,
    colorGradingInitialize,
    applyColorWheels,
    applyCpuGrading,
    colorGradingDispose,
    VideoEffectsEngine: vi.fn().mockImplementation(() => ({
      initialize: effectsInitialize,
      applyEffects: effectsApply,
      dispose: effectsDispose,
    })),
    ColorGradingEngine: vi.fn().mockImplementation(() => ({
      initialize: colorGradingInitialize,
      applyColorWheels,
      applyCpuGrading,
      dispose: colorGradingDispose,
    })),
  };
});

vi.mock("./video-effects-engine", async () => {
  const actual = await vi.importActual<typeof import("./video-effects-engine")>(
    "./video-effects-engine",
  );
  return {
    ...actual,
    VideoEffectsEngine: mocks.VideoEffectsEngine,
  };
});

vi.mock("./color-grading-engine", async () => {
  const actual = await vi.importActual<typeof import("./color-grading-engine")>(
    "./color-grading-engine",
  );
  return {
    ...actual,
    ColorGradingEngine: mocks.ColorGradingEngine,
  };
});

const makeBitmap = (id: string, width = 640, height = 360): ImageBitmap =>
  ({
    id,
    width,
    height,
    close: vi.fn(),
  }) as unknown as ImageBitmap;

const transform: Transform = {
  position: { x: 0, y: 0 },
  scale: { x: 1, y: 1 },
  rotation: 0,
  anchor: { x: 0.5, y: 0.5 },
  opacity: 1,
  fitMode: "contain",
};

const curves: CurvesValues = {
  rgb: [
    { x: 0, y: 0 },
    { x: 1, y: 0.85 },
  ],
  red: [
    { x: 0, y: 0 },
    { x: 1, y: 1 },
  ],
  green: [
    { x: 0, y: 0 },
    { x: 1, y: 1 },
  ],
  blue: [
    { x: 0, y: 0 },
    { x: 1, y: 1 },
  ],
};

const colorWheels: ColorWheelValues = {
  shadows: { r: 0.12, g: -0.04, b: -0.08 },
  midtones: { r: 0, g: 0, b: 0 },
  highlights: { r: 0, g: 0, b: 0 },
  shadowsLift: 0,
  midtonesGamma: 1,
  highlightsGain: 1,
};

const hsl: HSLValues = {
  hue: [12, 0, 0, 0, 0, 0, 0, 0],
  saturation: [0, 0.2, 0, 0, 0, 0, 0, 0],
  luminance: [0, 0, -0.1, 0, 0, 0, 0, 0],
};

const lut = {
  data: [0, 0, 0, 255, 255, 255],
  size: 2,
  intensity: 0.5,
};

const makeClip = (
  effects: Effect[],
  colorGrading: ClipColorGrading,
): Clip => ({
  id: "clip-1",
  mediaId: "media-1",
  trackId: "track-1",
  startTime: 0,
  duration: 5,
  inPoint: 0,
  outPoint: 5,
  effects,
  audioEffects: [],
  transform,
  colorGrading,
  volume: 1,
  keyframes: [],
});

const makeProject = (clip: Clip): Project => ({
  id: "project-1",
  name: "Export effects",
  createdAt: 0,
  modifiedAt: 0,
  settings: {
    width: 640,
    height: 360,
    frameRate: 30,
    sampleRate: 48000,
    channels: 2,
  },
  mediaLibrary: {
    items: [
      {
        id: "media-1",
        name: "clip.mp4",
        type: "video",
        fileHandle: null,
        blob: new Blob(["video"]),
        metadata: {
          duration: 5,
          width: 640,
          height: 360,
          frameRate: 30,
          codec: "h264",
          sampleRate: 48000,
          channels: 2,
          fileSize: 1024,
        },
        thumbnailUrl: null,
        waveformData: null,
      },
    ],
  },
  timeline: {
    tracks: [
      {
        id: "track-1",
        type: "video",
        name: "Video",
        clips: [clip],
        transitions: [],
        locked: false,
        hidden: false,
        muted: false,
        solo: false,
      },
    ],
    subtitles: [],
    duration: 5,
    markers: [],
  },
});

describe("VideoEngine export frame effects", () => {
  const ctx = {
    fillStyle: "",
    globalAlpha: 1,
    globalCompositeOperation: "source-over" as GlobalCompositeOperation,
    imageSmoothingEnabled: false,
    imageSmoothingQuality: "low",
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    scale: vi.fn(),
    drawImage: vi.fn(),
    fillRect: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    measureText: vi.fn(() => ({ width: 0 })),
    fillText: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.effectsInitialize.mockResolvedValue(true);
    mocks.colorGradingInitialize.mockReturnValue(undefined);

    class MockOffscreenCanvas {
      width: number;
      height: number;

      constructor(width: number, height: number) {
        this.width = width;
        this.height = height;
      }

      getContext(): typeof ctx {
        return ctx;
      }
    }

    vi.stubGlobal("OffscreenCanvas", MockOffscreenCanvas);
    vi.stubGlobal("self", {
      onmessage: null,
      postMessage: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("initializes without starting the retired frame-decode worker", async () => {
    const worker = vi.fn(() => { throw new Error("Unexpected frame-decode worker"); });
    vi.stubGlobal("Worker", worker);
    const { VideoEngine } = await import("./video-engine");
    const engine = new VideoEngine();

    await engine.initialize();

    expect(engine.isInitialized()).toBe(true);
    expect(worker).not.toHaveBeenCalled();
  });

  it("renders saved stabilization from the scoped source at its original source time", async () => {
    vi.stubEnv("VITE_PI_PLUGIN", "1");
    const sourceBitmap = makeBitmap("stabilized-source");
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue(makeBitmap("stabilized-output")));
    const clip: Clip = {
      ...makeClip([], {} as ClipColorGrading),
      id: "stabilized-clip", inPoint: 3, outPoint: 8,
      stabilization: {
        enabled: true, strength: 50, cropMode: "auto", analyzed: true,
        analysisVersion: STABILIZATION_ANALYSIS_VERSION,
        profile: {
          clipId: "stabilized-clip", samples: [], frameInterval: 1, duration: 5, sourceStartTime: 3,
          maxDisplacement: 30, analysisDimensions: { width: 640, height: 360 },
          corrections: [
            { dx: 0, dy: 0, rotation: 0, scale: 1 },
            { dx: 24, dy: -10, rotation: 0.12, scale: 1.04 },
          ],
        },
      },
    };
    const project = makeProject(clip);
    const url = "openreel-media://asset/draft-source";
    const media = project.mediaLibrary.items[0];
    const draft = {
      ...project,
      mediaLibrary: { items: [{ ...media, blob: null, openReelMediaUrl: url }] },
    };
    const { VideoEngine } = await import("./video-engine");
    const engine = new VideoEngine();
    engine.exportMode = true;

    await engine.initialize();
    const decode = vi.spyOn(engine, "decodeFrameWithMediaBunny").mockResolvedValue(sourceBitmap);
    await engine.renderFrame(draft, 1, 640, 360);

    expect(decode).toHaveBeenCalledWith(url, 4, 640, 360, media.id);
    expect(ctx.translate).toHaveBeenCalledWith(344, 170);
    expect(ctx.rotate).toHaveBeenCalledWith(expect.closeTo(0.12));
    expect(ctx.scale).toHaveBeenCalledWith(1.04, 1.04);
  });

  it("uses fresh slow-motion frames after replacing the source under the same media ID", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn().mockImplementation(async () => makeBitmap("clone")));
    const clip = { ...makeClip([], {} as ClipColorGrading), id: "slow-motion", speed: 0.5, smoothSlowMo: true };
    const base = makeProject(clip);
    const first = "openreel-media://asset/first";
    const replacement = "openreel-media://asset/replacement";
    const withSource = (openReelMediaUrl: string): Project => ({
      ...base, mediaLibrary: { items: [{ ...base.mediaLibrary.items[0], blob: null, openReelMediaUrl }] },
    });
    const { getSpeedEngine } = await import("./speed-engine");
    const { getFrameInterpolationEngine } = await import("./frame-interpolation");
    const { VideoEngine } = await import("./video-engine");
    const engine = new VideoEngine();
    const speed = getSpeedEngine();
    speed.setClipSpeed(clip.id, 0.5, 5);
    engine.exportMode = true;
    const interpolate = vi.spyOn(getFrameInterpolationEngine(), "interpolate").mockResolvedValue({
      frame: makeBitmap("interpolation"), computeTimeMs: 0, method: "blend",
    });

    try {
      await engine.initialize();
      const decode = vi.spyOn(engine, "decodeFrameWithMediaBunny")
        .mockImplementation(async (source) => makeBitmap(String(source)));
      await engine.renderFrame(withSource(first), 0.1, 640, 360);
      await engine.renderFrame(withSource(replacement), 0.1, 640, 360);

      expect(decode.mock.calls.map(([source]) => source)).toEqual([first, first, replacement, replacement]);
      expect(interpolate.mock.calls.map((args) => args[3])).toEqual([first, replacement]);
    } finally {
      speed.removeClip(clip.id);
      interpolate.mockRestore();
    }
  });

  const sharpen: Effect = { id: "sharp", type: "sharpen", enabled: true, params: { amount: 50 } };
  function keyedTransition(): Project {
    const first: Clip = {
      ...makeClip([sharpen, { ...sharpen, id: "off", enabled: false }], {}),
      id: "a", duration: 2, inPoint: 1, outPoint: 3,
      chromaKey: {
        enabled: true, keyColor: { r: 0, g: 1, b: 0 },
        tolerance: 0.3, edgeSoftness: 0.1, spillSuppression: 0.5,
      },
    };
    const second: Clip = { ...first, id: "b", startTime: 2, inPoint: 3, outPoint: 5 };
    const project = makeProject(first);
    const base = project.timeline.tracks[0];
    const overlay: Clip = {
      ...makeClip([sharpen], { colorWheels }), id: "pip", trackId: "overlay",
      transform: { ...transform, scale: { x: 0.5, y: 0.5 } },
    };
    return {
      ...project,
      timeline: {
        ...project.timeline,
        tracks: [
          { ...base, id: "overlay", clips: [overlay] },
          {
            ...base, clips: [first, second],
            transitions: [{
              id: "dissolve", type: "crossfade", clipAId: "a", clipBId: "b",
              duration: 1, params: {},
            }],
          },
        ],
      },
    };
  }

  it.each([[1.75, 2.75, 3], [2, 2.999998, 3], [2.25, 2.999998, 3.25]])(
    "reuses preview frames for both sides and the other video track at %s",
    async (time, left, right) => {
      const { VideoEngine } = await import("./video-engine");
      const engine = new VideoEngine();
      Object.assign(engine, { initialized: true, mediabunny: {} });
      const decode = vi.spyOn(engine, "decodeFrameWithMediaBunny").mockResolvedValue(null);
      const snapshot = vi.fn().mockResolvedValue(makeBitmap("composite"));
      vi.stubGlobal("createImageBitmap", snapshot);
      const frames = [makeBitmap("a"), makeBitmap("b"), makeBitmap("pip")];
      const graded = makeBitmap("graded");
      mocks.applyColorWheels.mockResolvedValueOnce({ image: graded });
      const provide = vi.fn()
        .mockResolvedValueOnce(frames[0])
        .mockResolvedValueOnce(frames[1])
        .mockResolvedValueOnce(frames[2]);

      await engine.renderFrame(keyedTransition(), time, 640, 360, provide);

      const keyed = [expect.objectContaining({ type: "chromaKey" }), sharpen];
      expect(provide).toHaveBeenCalledTimes(3);
      expect(provide).toHaveBeenNthCalledWith(1, expect.objectContaining({ id: "a" }), left, keyed, 640);
      expect(provide).toHaveBeenNthCalledWith(2, expect.objectContaining({ id: "b" }), right, keyed, 640);
      expect(provide).toHaveBeenNthCalledWith(3, expect.objectContaining({ id: "pip" }), time, [sharpen], 640);
      expect(decode).not.toHaveBeenCalled();
      expect(mocks.effectsApply).not.toHaveBeenCalled();
      expect(mocks.applyColorWheels).toHaveBeenCalledWith(frames[2], colorWheels);
      expect(ctx.drawImage).toHaveBeenCalledWith(frames[0], 0, 0, 640, 360);
      expect(ctx.drawImage).toHaveBeenCalledWith(frames[1], 0, 0, 640, 360);
      expect(ctx.drawImage).toHaveBeenCalledWith(graded, -320, -180, 640, 360);
      expect(snapshot).toHaveBeenCalledTimes(1);
      for (const frame of [...frames, graded]) expect(frame.close).toHaveBeenCalledOnce();
    },
  );

  it("bounds only ordinary transition holds, preserving reverse, speed and freeze timing", async () => {
    const { transitionSourceTime } = await import("./video-engine");
    const clip = makeClip([], {});
    expect(transitionSourceTime({ ...clip, inPoint: 4.999999, duration: 1e-6 }, 0.1)).toBe(4.999999);
    expect(transitionSourceTime({ ...clip, reversed: true }, 0)).toBe(5);
    expect(transitionSourceTime({ ...clip, speed: 2, duration: 2.5 }, 2.5)).toBe(5);
    expect(transitionSourceTime({
      ...clip,
      freezeFrames: [{ id: "f", clipId: clip.id, startTime: 1, sourceTime: 7, duration: 1 }],
    }, 1.5)).toBe(7);
  });

  it.each([2, 2.125])("keeps the trimmed tail out of an exported blur at %s", async time => {
    const { VideoEngine } = await import("./video-engine");
    const engine = new VideoEngine();
    Object.assign(engine, { initialized: true, mediabunny: {}, exportMode: true });
    // Delete [2, 3) from the same source, then close the gap on the timeline.
    const first = { ...makeClip([], {}), id: "a", duration: 2, outPoint: 2 };
    const second = { ...first, id: "b", startTime: 2, inPoint: 3, outPoint: 5 };
    const base = makeProject(first);
    const project: Project = {
      ...base,
      timeline: {
        ...base.timeline, duration: 4,
        tracks: [{
          ...base.timeline.tracks[0], clips: [first, second],
          transitions: [{
            id: "blur", type: "blur", clipAId: "a", clipBId: "b", duration: 0.5, params: {},
          }],
        }],
      },
    };
    const retained = makeBitmap("retained");
    const discarded = makeBitmap("discarded");
    const incoming = makeBitmap("incoming");
    const decode = vi.spyOn(engine, "decodeFrameWithMediaBunny")
      .mockImplementation(async (_, t) => t < 2 ? retained : t < 3 ? discarded : incoming);
    vi.stubGlobal("createImageBitmap", vi.fn(async () => makeBitmap("final")));

    await engine.renderFrame(project, time, 640, 360);

    expect(decode.mock.calls.map(([, t]) => t)).toEqual([1.999998, 3 + (time - 2)]);
    expect(ctx.drawImage).toHaveBeenCalledWith(retained, 0, 0, 640, 360);
    expect(ctx.drawImage).toHaveBeenCalledWith(incoming, 0, 0, 640, 360);
    expect(ctx.drawImage.mock.calls.map(([image]) => image)).not.toContain(discarded);
  });

  it("rejects a differently scaled preview, restores its effect and keeps export isolated", async () => {
    const { VideoEngine } = await import("./video-engine");
    const engine = new VideoEngine();
    Object.assign(engine, { initialized: true, mediabunny: {} });
    const original = makeBitmap("source");
    const invalid = makeBitmap("wrong-size", 320, 180);
    const provide = vi.fn().mockResolvedValue(invalid);
    const decode = vi.spyOn(engine, "decodeFrameWithMediaBunny").mockResolvedValue(original);
    mocks.effectsApply.mockImplementation(async () => ({ image: makeBitmap("sharp") }));
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue(makeBitmap("final")));
    const project = makeProject(makeClip([sharpen], {}));

    await engine.renderFrame(project, 1, 640, 360, provide);
    expect(invalid.close).toHaveBeenCalledOnce();
    expect(mocks.effectsApply).toHaveBeenCalledWith(original, [sharpen]);
    engine.exportMode = true;
    await engine.renderFrame(project, 2, 640, 360, provide);
    expect(provide).toHaveBeenCalledOnce();
    expect(decode).toHaveBeenCalledTimes(2);
    expect(mocks.effectsApply).toHaveBeenCalledTimes(2);
  });

  it("closes a completed transition side if its peer cannot be decoded", async () => {
    const { VideoEngine } = await import("./video-engine");
    const engine = new VideoEngine();
    Object.assign(engine, { initialized: true, mediabunny: {} });
    vi.spyOn(engine, "decodeFrameWithMediaBunny").mockRejectedValue(new Error("decoder lost"));
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue(makeBitmap("final")));
    const first = makeBitmap("a");
    const provide = vi.fn().mockResolvedValueOnce(first)
      .mockResolvedValueOnce(null).mockImplementation(async () => makeBitmap("fallback"));
    mocks.applyColorWheels.mockResolvedValueOnce({ image: makeBitmap("graded") });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await engine.renderFrame(keyedTransition(), 1.75, 640, 360, provide);
      expect(first.close).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("transition render failed"), expect.any(Error));
    } finally {
      warn.mockRestore();
    }
  });

  it("exports active clip effects and every color-grading stage", async () => {
    const sourceBitmap = makeBitmap("source");
    const effectsBitmap = makeBitmap("effects");
    const colorWheelsBitmap = makeBitmap("color-wheels");
    const cpuGradedBitmap = makeBitmap("cpu-graded");
    const whiteBalancedBitmap = makeBitmap("white-balanced");
    const finalBitmap = makeBitmap("final");

    mocks.effectsApply.mockImplementation(
      async (_image: ImageBitmap, effects: Effect[]) => ({
        image: effects.some((effect) => effect.id.startsWith("wb-"))
          ? whiteBalancedBitmap
          : effectsBitmap,
        processingTime: 1,
        gpuAccelerated: false,
      }),
    );
    mocks.applyColorWheels.mockResolvedValue({
      image: colorWheelsBitmap,
      processingTime: 1,
    });
    mocks.applyCpuGrading.mockResolvedValue({
      image: cpuGradedBitmap,
      processingTime: 1,
    });
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue(finalBitmap));

    const clipEffect: Effect = {
      id: "brightness-1",
      type: "brightness",
      enabled: true,
      params: { value: 1.2 },
    };
    const colorGrading: ClipColorGrading = {
      colorWheels,
      curves,
      lut,
      hsl,
      temperature: 22,
      tint: -14,
    };
    const clip = makeClip([clipEffect], colorGrading);
    const project = makeProject(clip);
    const { VideoEngine } = await import("./video-engine");
    const engine = new VideoEngine();

    Object.assign(engine as unknown as Record<string, unknown>, {
      initialized: true,
      mediabunny: {},
    });
    vi.spyOn(
      engine as unknown as {
        decodeFrameWithMediaBunny: () => Promise<ImageBitmap>;
      },
      "decodeFrameWithMediaBunny",
    ).mockResolvedValue(sourceBitmap);

    const result = await engine.renderFrame(project, 1, 640, 360);

    expect(result.image).toBe(finalBitmap);
    expect(mocks.effectsApply).toHaveBeenNthCalledWith(1, sourceBitmap, [
      clipEffect,
    ]);
    expect(mocks.applyColorWheels).toHaveBeenCalledWith(
      effectsBitmap,
      colorWheels,
    );
    expect(mocks.applyCpuGrading).toHaveBeenCalledWith(colorWheelsBitmap, {
      curves,
      lut: {
        ...lut,
        data: new Uint8Array(lut.data),
      },
      hsl,
    });
    expect(mocks.effectsApply).toHaveBeenNthCalledWith(2, cpuGradedBitmap, [
      {
        id: "wb-temperature",
        type: "temperature",
        enabled: true,
        params: { value: 22 },
      },
      {
        id: "wb-tint",
        type: "tint",
        enabled: true,
        params: { value: -14 },
      },
    ]);
    expect(ctx.drawImage).toHaveBeenCalledWith(
      whiteBalancedBitmap,
      -320,
      -180,
      640,
      360,
    );
    expect(sourceBitmap.close).toHaveBeenCalledTimes(1);
    expect(effectsBitmap.close).toHaveBeenCalledTimes(1);
    expect(colorWheelsBitmap.close).toHaveBeenCalledTimes(1);
    expect(cpuGradedBitmap.close).toHaveBeenCalledTimes(1);
    expect(whiteBalancedBitmap.close).toHaveBeenCalledTimes(1);
  });

  it("does not scale an output-sized decoded frame twice", async () => {
    const outputSizedBitmap = makeBitmap("output-sized", 320, 180);
    const finalBitmap = makeBitmap("scaled-final", 320, 180);
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue(finalBitmap));

    const project = makeProject(makeClip([], {} as ClipColorGrading));
    const { VideoEngine } = await import("./video-engine");
    const engine = new VideoEngine();
    Object.assign(engine as unknown as Record<string, unknown>, {
      initialized: true,
      mediabunny: {},
    });
    vi.spyOn(
      engine as unknown as {
        decodeFrameWithMediaBunny: () => Promise<ImageBitmap>;
      },
      "decodeFrameWithMediaBunny",
    ).mockResolvedValue(outputSizedBitmap);

    await engine.renderFrame(project, 1, 320, 180);

    expect(ctx.scale).toHaveBeenCalledWith(1, 1);
    expect(ctx.scale).not.toHaveBeenCalledWith(0.5, 0.5);
    expect(ctx.drawImage).toHaveBeenCalledWith(
      outputSizedBitmap,
      -160,
      -90,
      320,
      180,
    );
  });

  it("recreates the effects engine and retries a transient export failure", async () => {
    const sourceBitmap = makeBitmap("retry-source");
    const processedBitmap = makeBitmap("retry-processed");
    const finalBitmap = makeBitmap("retry-final");
    const clipEffect: Effect = {
      id: "contrast-retry",
      type: "contrast",
      enabled: true,
      params: { value: 1.2 },
    };

    mocks.effectsApply
      .mockRejectedValueOnce(new Error("transient effects failure"))
      .mockResolvedValueOnce({
        image: processedBitmap,
        processingTime: 1,
        gpuAccelerated: false,
      });
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue(finalBitmap));

    const project = makeProject(makeClip([clipEffect], {} as ClipColorGrading));
    const { VideoEngine } = await import("./video-engine");
    const engine = new VideoEngine();
    engine.exportMode = true;
    Object.assign(engine as unknown as Record<string, unknown>, {
      initialized: true,
      mediabunny: {},
    });
    vi.spyOn(
      engine as unknown as {
        decodeFrameWithMediaBunny: () => Promise<ImageBitmap>;
      },
      "decodeFrameWithMediaBunny",
    ).mockResolvedValue(sourceBitmap);

    const result = await engine.renderFrame(project, 1, 640, 360);

    expect(result.image).toBe(finalBitmap);
    expect(mocks.effectsApply).toHaveBeenCalledTimes(2);
    expect(mocks.effectsDispose).toHaveBeenCalledTimes(1);
    expect(mocks.VideoEffectsEngine).toHaveBeenCalledTimes(2);
    expect(ctx.drawImage).toHaveBeenCalledWith(
      processedBitmap,
      -320,
      -180,
      640,
      360,
    );
  });

  it("applies ordered effects to isolated overlay canvases before compositing", async () => {
    const sourceBitmap = makeBitmap("overlay-source");
    const processedBitmap = makeBitmap("overlay-processed");
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue(sourceBitmap));
    mocks.effectsApply.mockResolvedValue({
      image: processedBitmap,
      processingTime: 1,
      gpuAccelerated: false,
    });
    const effects: Effect[] = [
      {
        id: "shader-first",
        type: "shader",
        enabled: true,
        params: { shaderId: "paper-halftone-dots" },
      },
      {
        id: "brightness-second",
        type: "brightness",
        enabled: true,
        params: { value: 20 },
      },
    ];
    const { VideoEngine } = await import("./video-engine");
    const engine = new VideoEngine() as unknown as {
      drawOverlayCanvasWithEffects: (
        context: typeof ctx,
        source: OffscreenCanvas,
        overlayEffects: readonly Effect[],
        width: number,
        height: number,
      ) => Promise<void>;
    };
    const overlayCanvas = new OffscreenCanvas(640, 360);

    await engine.drawOverlayCanvasWithEffects(
      ctx,
      overlayCanvas,
      effects,
      640,
      360,
    );

    expect(mocks.effectsApply).toHaveBeenCalledWith(sourceBitmap, effects);
    expect(ctx.drawImage).toHaveBeenCalledWith(
      processedBitmap,
      0,
      0,
      640,
      360,
    );
    expect(sourceBitmap.close).toHaveBeenCalledTimes(1);
    expect(processedBitmap.close).toHaveBeenCalledTimes(1);
  });

  it("renders active adjustment-layer effects into the final preview/export composite", async () => {
    const sourceBitmap = makeBitmap("adjustment-clip");
    const compositeSnapshot = makeBitmap("adjustment-source");
    const adjustedBitmap = makeBitmap("adjustment-result");
    const finalBitmap = makeBitmap("adjustment-final");
    const adjustmentEffect: Effect = {
      id: "adjustment-contrast",
      type: "contrast",
      enabled: true,
      params: { value: 1.35 },
    };
    mocks.effectsApply.mockResolvedValue({
      image: adjustedBitmap,
      processingTime: 1,
      gpuAccelerated: false,
    });
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn()
        .mockResolvedValueOnce(compositeSnapshot)
        .mockResolvedValueOnce(finalBitmap),
    );

    const project: Project = {
      ...makeProject(makeClip([], {} as ClipColorGrading)),
      adjustmentLayers: [{
        id: "adjustment-1",
        trackId: "track-1",
        name: "Section grade",
        startTime: 0,
        duration: 4,
        effects: [adjustmentEffect],
        opacity: 0.4,
        blendMode: "difference",
        enabled: true,
        affectedTracks: "all",
        transform,
      }],
    };
    const { VideoEngine } = await import("./video-engine");
    const engine = new VideoEngine();
    Object.assign(engine as unknown as Record<string, unknown>, {
      initialized: true,
      mediabunny: {},
    });
    vi.spyOn(
      engine as unknown as { decodeFrameWithMediaBunny: () => Promise<ImageBitmap> },
      "decodeFrameWithMediaBunny",
    ).mockResolvedValue(sourceBitmap);

    const result = await engine.renderFrame(project, 1, 640, 360);

    expect(result.image).toBe(finalBitmap);
    expect(mocks.effectsApply).toHaveBeenCalledWith(compositeSnapshot, [adjustmentEffect]);
    expect(ctx.drawImage).toHaveBeenCalledWith(adjustedBitmap, 0, 0, 640, 360);
    expect(ctx.globalAlpha).toBe(0.4);
    expect(ctx.globalCompositeOperation).toBe("difference");
    expect(compositeSnapshot.close).toHaveBeenCalledTimes(1);
    expect(adjustedBitmap.close).toHaveBeenCalledTimes(1);
  });
});
