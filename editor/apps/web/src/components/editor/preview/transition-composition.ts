import type { Project, VideoEngine } from "@openreel/core";

export type PreviewFrameProvider = NonNullable<Parameters<VideoEngine["renderFrame"]>[4]>;

// A transition replaces only its own track. Use the export compositor during
// that window so the other tracks, captions and adjustment layers draw once.
export async function drawTransitionComposition(
  ctx: CanvasRenderingContext2D,
  engine: Pick<VideoEngine, "renderFrame"> | null,
  project: Project,
  time: number,
  isCurrent: () => boolean,
  provide?: PreviewFrameProvider,
  beforePresent?: () => Promise<void>,
): Promise<boolean> {
  if (!engine) return false;
  const { width, height } = ctx.canvas;
  try {
    const { image } = provide
      ? await engine.renderFrame(project, time, width, height, provide)
      : await engine.renderFrame(project, time, width, height);
    try {
      if (beforePresent) await beforePresent();
      if (!isCurrent() || ctx.canvas.width !== width || ctx.canvas.height !== height) return true;
      ctx.drawImage(image, 0, 0, width, height);
      return true;
    } finally {
      image.close();
    }
  } catch (error) {
    console.warn("[Preview] Transition composition failed:", error);
    return false;
  }
}
