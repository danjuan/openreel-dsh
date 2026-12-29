import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createControls } from "./agent-controls";
import { checkParams, type Args } from "./operation-schema";
import { requireOperations } from "../test/agent-coverage";

const completed = requireOperations(createControls().operations);

let controls: ReturnType<typeof createControls>;
function mount(content: string) {
  document.body.innerHTML = '<div class="pi-draft-editor">' + content + "</div>";
}
function run(name: keyof typeof controls.operations, params: Args) {
  const operation = controls.operations[name];
  checkParams(operation.params, params);
  const result = operation.run(params);
  completed(name);
  return result;
}

beforeEach(() => {
  controls = createControls();
  // JSDOM has no layout. Use known nonzero rectangles to check that events
  // stay relative to the referenced controls rather than the whole window.
  const bounds = new DOMRect(10, 20, 200, 100);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(bounds);
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([bounds] as unknown as DOMRectList);
  if (!globalThis.PointerEvent) vi.stubGlobal("PointerEvent", MouseEvent);
});
afterEach(() => {
  controls.reset();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("control.click sends a relative pointer sequence and consumes the entire inspection", () => {
  mount("<button aria-pressed=false>Grid</button><button>Other</button>");
  const button = document.querySelector("button")!;
  const events: string[] = [];
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
    button.addEventListener(type, event => events.push(event.type));
  }
  button.onclick = event => {
    button.setAttribute("aria-pressed", "true");
    button.textContent = [event.clientX, event.clientY, event.shiftKey].join("/");
  };
  const [first, other] = controls.list();
  run("control.click", { ref: first.ref, x: 0.25, y: 0.4, shift: true });
  expect(events).toEqual(["pointerdown", "mousedown", "pointerup", "mouseup", "click"]);
  expect(button).toHaveTextContent("60/60/true");
  expect(() => run("control.click", { ref: other.ref })).toThrow(/Stale/);
  expect(controls.list()[0].pressed).toBe("true");
});

it("control.doubleClick dispatches a double-click to a specific asset", () => {
  mount("<button>Clip</button>");
  const button = document.querySelector("button")!;
  button.ondblclick = event => { button.textContent = "Insert " + event.detail; };
  run("control.doubleClick", { ref: controls.list()[0].ref });
  expect(button).toHaveTextContent("Insert 2");
});

it("control.context sends the right button at the chosen point", () => {
  mount("<canvas aria-label='Timeline'></canvas>");
  const canvas = document.querySelector("canvas")!;
  canvas.oncontextmenu = event => { canvas.dataset.menu = [event.button, event.clientX].join("/"); };
  run("control.context", { ref: controls.list()[0].ref, x: 0.75 });
  expect(canvas.dataset.menu).toBe("2/160");
});

it("control.hover reaches enter and pointer-position listeners", () => {
  mount("<button>Filter</button>");
  const button = document.querySelector("button")!;
  const seen: string[] = [];
  button.onmouseover = event => { seen.push(event.type); };
  button.onmousemove = event => { seen.push(event.type); };
  run("control.hover", { ref: controls.list()[0].ref });
  expect(seen).toEqual(["mouseover", "mousemove"]);
});

it("control.change respects field constraints and dispatches native input and change", () => {
  mount('<input type="number" min="0" max="10" step="2" value="4">' +
    '<select><option>A</option><option disabled>B</option><option>C</option></select>' +
    '<input type="checkbox"><textarea maxlength="5">old</textarea><input readonly>');
  const [number, check] = document.querySelectorAll("input");
  const select = document.querySelector("select")!;
  const area = document.querySelector("textarea")!;
  const seen: string[] = [];
  number.oninput = event => { seen.push(event.type); };
  number.onchange = event => { seen.push(event.type); };
  const change = (index: number, value: unknown) => run("control.change", { ref: controls.list()[index].ref, value });
  expect(() => change(0, 3)).toThrow(/range/);
  expect(() => change(0, 12)).toThrow(/range/);
  expect(number.value).toBe("4");
  change(0, 6);
  expect(number.value).toBe("6");
  expect(seen).toEqual(["input", "change"]);
  expect(() => change(1, "B")).toThrow(/disabled/);
  expect(select.value).toBe("A");
  change(1, "C");
  expect(select.value).toBe("C");
  change(2, true);
  expect(check.checked).toBe(true);
  expect(() => change(2, "false")).toThrow(/boolean/);
  expect(() => change(3, "too long")).toThrow();
  change(3, "new");
  expect(area.value).toBe("new");
  expect(() => change(4, "x")).toThrow();
});

it("control.key accepts navigation keys but cannot dispatch arbitrary shortcuts", () => {
  mount('<button role="tab">Tab</button>');
  const button = document.querySelector("button")!;
  button.onkeydown = event => { button.dataset.key = event.key; };
  const { ref } = controls.list()[0];
  expect(() => run("control.key", { ref, key: "Delete" })).toThrow();
  expect(button.dataset.key).toBeUndefined();
  run("control.key", { ref, key: "ArrowRight" });
  expect(button).toHaveFocus();
  expect(button.dataset.key).toBe("ArrowRight");
});

it("control.scroll uses the requested wheel distance and respects preventDefault", () => {
  mount('<div role="listbox" data-or-events="onWheel"></div>');
  const panel = document.querySelector<HTMLElement>("[role=listbox]")!;
  run("control.scroll", { ref: controls.list()[0].ref, delta: 70 });
  expect(panel.scrollTop).toBe(70);
  panel.onwheel = event => { if (event.altKey) event.preventDefault(); };
  run("control.scroll", { ref: controls.list()[0].ref, delta: 30, alt: true });
  expect(panel.scrollTop).toBe(70);
});

it("control.drag resolves both handles before starting a drag", () => {
  mount("<canvas></canvas><button>Target</button>");
  const from = document.querySelector("canvas")!;
  const to = document.querySelector("button")!;
  vi.spyOn(to, "getBoundingClientRect").mockReturnValue(new DOMRect(110, 210, 50, 100));
  const seen: string[] = [];
  from.addEventListener("pointerdown", event => seen.push("down:" + event.clientX));
  to.addEventListener("pointermove", event => seen.push("move:" + event.clientY));
  to.addEventListener("pointerup", event => seen.push("up:" + event.buttons));
  const [source, target] = controls.list();
  const gesture = { ref: source.ref, x: 0, y: 0, toX: 1, toY: 0.5 };
  expect(() => run("control.drag", { ...gesture, targetRef: "absent" })).toThrow(/Stale/);
  expect(seen).toEqual([]);
  run("control.drag", { ...gesture, targetRef: target.ref });
  expect(seen).toEqual(["down:10", "move:260", "up:0"]);
});

it("omits privileged, hidden, link, form and non-editor controls from inspection", () => {
  mount('<div class="dsh-review"><button>Grant</button></div>' +
    '<dialog open><button>Approve</button></dialog><div inert><button>Inert</button></div>' +
    '<div hidden><button>Hidden</button></div><button style="display:none">Not shown</button>' +
    '<form action="/"><button>Send</button></form><a href="/"><button>Navigate</button></a>' +
    '<input type="password"><input type="url"><input type="hidden"><input type="file">' +
    '<button disabled>Disabled</button><input aria-label="Title" value="private draft">');
  document.body.insertAdjacentHTML("beforeend", "<button>Outside</button>");
  const list = controls.list();
  expect(list.map(item => item.label)).toEqual(["Disabled", "Title"]);
  expect(JSON.stringify(list)).not.toContain("private draft");
  expect(() => run("control.click", { ref: list[0].ref })).toThrow(/disabled/);
  expect(() => run("control.click", { ref: "button" })).toThrow(/Stale/);
  for (const extra of [{ selector: "button" }, { x: 1.1 }, { approved: true }, { clientX: -1 }, { event: "submit" }]) {
    expect(() => run("control.click", { ref: list[1].ref, ...extra })).toThrow();
  }
});

it("invalidates re-inspected, detached, relabelled, hidden and reset handles", () => {
  mount("<button>Before</button>");
  const button = document.querySelector("button")!;
  const click = vi.fn();
  button.onclick = click;
  const stale = (invalidate: () => void) => {
    const { ref } = controls.list()[0];
    invalidate();
    expect(() => run("control.click", { ref })).toThrow(/Stale/);
  };
  stale(() => controls.list());
  stale(() => controls.reset());
  stale(() => { button.textContent = "After"; });
  stale(() => { button.hidden = true; });
  button.hidden = false;
  stale(() => button.remove());
  expect(click).not.toHaveBeenCalled();
});

it("requires a real host confirmation before a destructive editor action", () => {
  mount("<button>删除片段</button>");
  const button = document.querySelector("button")!;
  button.onclick = () => button.remove();
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  const { ref } = controls.list()[0];
  expect(() => run("control.click", { ref })).toThrow(/cancelled/);
  expect(button.isConnected).toBe(true);
  run("control.click", { ref: controls.list()[0].ref });
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(button.isConnected).toBe(false);
});

it("keeps text cue content private and supports dragging between pages of one inspection", () => {
  mount('<div role="button" data-or-text-id="cue1" aria-label="Select text clip Private words">Private words</div><button>End</button>');
  const list = controls.list();
  expect(list[0]).toMatchObject({ label:"Text clip",clipId:"cue1" });
  expect(JSON.stringify(list)).not.toContain("Private words");
  expect(controls.list(true)).toEqual(list);
  run("control.drag",{ ref:list[0].ref,targetRef:list[1].ref,toX:0.5,toY:0.5 });
});
