import { expect, it, vi } from "vitest";
import { keyboardShortcuts } from "./keyboard-shortcuts";

it("keeps menu and toolbar navigation in the controls and preserves timeline shortcuts elsewhere", () => {
  const fixture = document.createElement("div");
  fixture.innerHTML = `
    <div data-pi-assets-nav><button type="button">Media</button></div>
    <div role="menu"><div role="menuitem">Recipes</div></div>
    <div class="dsh-tools"><button type="button">Import media</button></div>
    <div role="dialog"><button type="button">Cancel</button></div>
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
    press("[role=menuitem]", "ArrowDown");
    press("[role=dialog] button", "ArrowDown");
    press(".dsh-tools button", " ");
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

it("leaves unimplemented export and text shortcuts to the browser", () => {
  keyboardShortcuts.startListening();
  try {
    for (const combo of [{ key: "e", ctrlKey: true }, { key: "e", metaKey: true }, { key: "t" }]) {
      const event = new KeyboardEvent("keydown", { ...combo, bubbles: true, cancelable: true });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
  } finally {
    keyboardShortcuts.stopListening();
  }
});
