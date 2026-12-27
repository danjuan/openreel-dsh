import { expect, it, vi } from "vitest";
import { keyboardShortcuts } from "./keyboard-shortcuts";

it("keeps Pi media navigation keys in the controls and preserves timeline shortcuts elsewhere", () => {
  const fixture = document.createElement("div");
  fixture.innerHTML = `
    <div data-pi-assets-nav><button type="button">Media</button></div>
    <div class="pi-assets-menu"><div role="menuitem">Templates</div></div>
    <div class="pi-template-dialog"><button type="button">Cancel</button></div>
    <div data-timeline></div>
  `;
  document.body.append(fixture);
  const jump = vi.fn();
  const play = vi.fn();
  const removeJump = keyboardShortcuts.registerHandler("playback.jump5Forward", jump);
  const removePlay = keyboardShortcuts.registerHandler("playback.playPause", play);
  const press = (selector: string, key: string) => {
    const button = fixture.querySelector(selector);
    expect(button).not.toBeNull();
    button?.dispatchEvent(new KeyboardEvent("keydown", {
      key,
      code: key === " " ? "Space" : key,
      bubbles: true,
      cancelable: true,
    }));
  };
  keyboardShortcuts.startListening();
  try {
    press(".pi-assets-menu [role=menuitem]", "ArrowDown");
    press(".pi-template-dialog button", "ArrowDown");
    press("[data-pi-assets-nav] button", " ");
    expect(jump).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
    press("[data-timeline]", "ArrowDown");
    press("[data-timeline]", " ");
    expect(jump).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledTimes(1);
  } finally {
    keyboardShortcuts.stopListening();
    removeJump();
    removePlay();
    fixture.remove();
  }
});
