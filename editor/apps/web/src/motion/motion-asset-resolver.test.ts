import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  MediaItem,
  MotionAsset,
} from "@openreel/core";
import {
  clearWebMotionAssetBitmapCache,
  createWebMotionAssetResolver,
} from "./motion-asset-resolver";

describe("web motion asset resolver", () => {
  beforeEach(() => {
    clearWebMotionAssetBitmapCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    Object.defineProperty(window, "openreel", {
      configurable: true,
      value: undefined,
    });
    clearWebMotionAssetBitmapCache();
  });

  it("resolves image media blobs through a shared bitmap cache", async () => {
    const blob = new Blob(["image"], { type: "image/png" });
    const bitmap = {
      width: 8,
      height: 8,
      close: vi.fn(),
    } as unknown as ImageBitmap;
    const createImageBitmapMock = vi.fn().mockResolvedValue(bitmap);
    vi.stubGlobal("createImageBitmap", createImageBitmapMock);

    const resolver = createWebMotionAssetResolver([
      {
        id: "media-1",
        type: "image",
        blob,
      } as unknown as MediaItem,
    ]);
    const asset: MotionAsset = {
      id: "asset-1",
      type: "image",
      name: "Logo",
      mediaId: "media-1",
    };

    await expect(resolver.resolveImageAsset(asset)).resolves.toBe(bitmap);
    await expect(resolver.resolveImageAsset(asset)).resolves.toBe(bitmap);
    expect(createImageBitmapMock).toHaveBeenCalledTimes(1);
    expect(createImageBitmapMock).toHaveBeenCalledWith(blob);
  });

  it("ignores non-image motion assets", async () => {
    const createImageBitmapMock = vi.fn();
    vi.stubGlobal("createImageBitmap", createImageBitmapMock);
    const resolver = createWebMotionAssetResolver([]);

    await expect(
      resolver.resolveImageAsset({
        id: "asset-1",
        type: "svg",
        name: "Vector",
      }),
    ).resolves.toBeNull();
    expect(createImageBitmapMock).not.toHaveBeenCalled();
  });
});
