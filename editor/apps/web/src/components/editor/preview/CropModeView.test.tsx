import "../../../test/install-local-storage-mock";
import { createClip } from "@openreel/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CropModeView } from "./CropModeView";

afterEach(cleanup);

it("commits the last drag position on mouseup and releases the listeners", () => {
  const clip = createClip("image", "track");
  const crop = { x: 0, y: 0, width: 0.5, height: 0.5 };
  const onCropChange = vi.fn();
  const { container } = render(
    <CropModeView
      clip={{ ...clip, transform: { ...clip.transform, crop } }}
      videoSrc="blob:fixture"
      mediaType="image"
      currentTime={0}
      canvasWidth={400}
      canvasHeight={200}
      onCropChange={onCropChange}
      onComplete={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  const image = screen.getByRole("img", { name: "Crop preview" });
  Object.defineProperties(image, {
    naturalWidth: { value: 800 },
    naturalHeight: { value: 400 },
  });
  fireEvent.load(image);
  const box = container.querySelector(".cursor-move");
  if (!box) throw new Error("Missing crop box");
  fireEvent.mouseDown(box, { clientX: 10, clientY: 10 });
  fireEvent.mouseMove(window, { clientX: 50, clientY: 40 });
  fireEvent.mouseMove(window, { clientX: 110, clientY: 60 });
  expect(onCropChange).not.toHaveBeenCalled();
  fireEvent.mouseUp(window);
  expect(onCropChange).toHaveBeenCalledWith({ ...crop, x: 0.25, y: 0.25 });
  fireEvent.mouseMove(window, { clientX: 10, clientY: 10 });
  fireEvent.mouseUp(window);
  expect(onCropChange).toHaveBeenCalledTimes(1);
});
